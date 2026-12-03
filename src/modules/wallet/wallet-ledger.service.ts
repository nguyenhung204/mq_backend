import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import {
  WALLET_CURRENCY_PTS,
  WalletTxDirection,
  WalletTxReason,
} from '../../common/constants/wallet.constants';
import {
  WalletAmountInvalidException,
  WalletInsufficientBalanceException,
  WalletNegativeBalanceException,
  WalletNotFoundException,
} from '../../common/errors/domain.exceptions';
import {
  addCents,
  centsBigIntToString,
  parseDecimalToCentsBigInt,
  subCents,
} from '../../common/money/money.util';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';

function balanceToCents(balance: string): bigint {
  return parseDecimalToCentsBigInt(balance, 2);
}

/**
 * Ledger-level guard (the HTTP DTOs only protect the API edge): reject
 * NaN/Infinity, empty strings, and negative amounts, which would otherwise
 * corrupt balances or invert a debit into a credit. Zero is allowed on purpose:
 * commission credits can legitimately round to 0.00 points and must keep working.
 * Uses integer BigInt cents for all balance math to avoid float drift.
 */
function ledgerAmountCents(n: number | string): bigint {
  if (typeof n === 'string') {
    const trimmed = n.trim();
    if (trimmed === '') {
      throw new WalletAmountInvalidException();
    }
    if (/^-?\d+(?:\.\d{1,2})?$/.test(trimmed)) {
      const cents = parseDecimalToCentsBigInt(trimmed, 2);
      if (cents < 0n) {
        throw new WalletAmountInvalidException();
      }
      return cents;
    }
    const v = Number(trimmed);
    if (!Number.isFinite(v) || v < 0) {
      throw new WalletAmountInvalidException();
    }
    return BigInt(Math.round(v * 100));
  }
  if (typeof n === 'number') {
    if (!Number.isFinite(n) || n < 0) {
      throw new WalletAmountInvalidException();
    }
    return BigInt(Math.round(n * 100));
  }
  throw new WalletAmountInvalidException();
}

export interface LedgerCreditInput {
  userId: string;
  amount: number | string;
  reason: WalletTxReason;
  refType?: string | null;
  refId?: string | null;
  counterpartyUserId?: string | null;
  meta?: Record<string, unknown> | null;
}

export interface LedgerDebitAvailableInput extends LedgerCreditInput {
  /** When true, move from available to frozen instead of removing funds. */
  freeze?: boolean;
  /** MQ-04: commission clawback only. The debit is taken in full even if available goes below zero. */
  allowNegative?: boolean;
}

@Injectable()
export class WalletLedgerService {
  constructor(
    @InjectRepository(Wallet)
    private readonly wallets: Repository<Wallet>,
    @InjectRepository(WalletTransaction)
    private readonly txs: Repository<WalletTransaction>,
  ) {}

  async ensureWallet(
    userId: string,
    manager?: EntityManager,
  ): Promise<Wallet> {
    const repo = manager ? manager.getRepository(Wallet) : this.wallets;
    const existing = await repo.findOne({ where: { userId } });
    if (existing) return existing;
    const created = repo.create({
      userId,
      availableBalance: '0.00',
      frozenBalance: '0.00',
      currency: WALLET_CURRENCY_PTS,
    });
    return repo.save(created);
  }

  async getWalletOrFail(userId: string): Promise<Wallet> {
    const wallet = await this.wallets.findOne({ where: { userId } });
    if (!wallet) throw new WalletNotFoundException();
    return wallet;
  }

  private async lockWallet(
    manager: EntityManager,
    userId: string,
  ): Promise<Wallet> {
    const wallet = await manager
      .getRepository(Wallet)
      .createQueryBuilder('w')
      .setLock('pessimistic_write')
      .where('w.user_id = :userId', { userId })
      .getOne();
    if (!wallet) throw new WalletNotFoundException();
    return wallet;
  }

  private async appendTx(
    manager: EntityManager,
    input: {
      wallet: Wallet;
      direction: WalletTxDirection;
      reason: WalletTxReason;
      amount: string;
      counterpartyUserId?: string | null;
      refType?: string | null;
      refId?: string | null;
      meta?: Record<string, unknown> | null;
    },
  ): Promise<WalletTransaction> {
    const row = manager.getRepository(WalletTransaction).create({
      walletId: input.wallet.id,
      userId: input.wallet.userId,
      direction: input.direction,
      reason: input.reason,
      amount: input.amount,
      availableAfter: input.wallet.availableBalance,
      frozenAfter: input.wallet.frozenBalance,
      counterpartyUserId: input.counterpartyUserId ?? null,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      meta: input.meta ?? null,
    });
    return manager.getRepository(WalletTransaction).save(row);
  }

  /** Credit available balance (commission, P2P in, release). */
  async credit(
    input: LedgerCreditInput,
    manager?: EntityManager,
  ): Promise<WalletTransaction> {
    const run = async (em: EntityManager) => {
      const amtCents = ledgerAmountCents(input.amount);
      const amount = centsBigIntToString(amtCents, 2);
      await this.ensureWallet(input.userId, em);
      const wallet = await this.lockWallet(em, input.userId);
      wallet.availableBalance = centsBigIntToString(
        addCents(balanceToCents(wallet.availableBalance), amtCents),
        2,
      );
      await em.getRepository(Wallet).save(wallet);
      return this.appendTx(em, {
        wallet,
        direction: WalletTxDirection.IN,
        reason: input.reason,
        amount,
        counterpartyUserId: input.counterpartyUserId,
        refType: input.refType,
        refId: input.refId,
        meta: input.meta,
      });
    };
    if (manager) return run(manager);
    return this.wallets.manager.transaction(run);
  }

  /** Debit available (P2P out) or freeze for withdraw. */
  async debitAvailable(
    input: LedgerDebitAvailableInput,
    manager?: EntityManager,
  ): Promise<WalletTransaction> {
    const run = async (em: EntityManager) => {
      const amtCents = ledgerAmountCents(input.amount);
      const amount = centsBigIntToString(amtCents, 2);
      const wallet = await this.lockWallet(em, input.userId);
      const availCents = balanceToCents(wallet.availableBalance);
      // a freeze (withdraw) never overdraws, whatever the caller asks
      if (availCents < amtCents && (!input.allowNegative || input.freeze)) {
        if (availCents < 0n) throw new WalletNegativeBalanceException();
        throw new WalletInsufficientBalanceException();
      }
      wallet.availableBalance = centsBigIntToString(
        subCents(availCents, amtCents),
        2,
      );
      if (input.freeze) {
        wallet.frozenBalance = centsBigIntToString(
          addCents(balanceToCents(wallet.frozenBalance), amtCents),
          2,
        );
      }
      await em.getRepository(Wallet).save(wallet);
      return this.appendTx(em, {
        wallet,
        direction: WalletTxDirection.OUT,
        reason: input.reason,
        amount,
        counterpartyUserId: input.counterpartyUserId,
        refType: input.refType,
        refId: input.refId,
        meta: input.meta,
      });
    };
    if (manager) return run(manager);
    return this.wallets.manager.transaction(run);
  }

  /** Move frozen back to available (reject / pay fail). */
  async releaseFrozen(
    input: LedgerCreditInput,
    manager?: EntityManager,
  ): Promise<WalletTransaction> {
    const run = async (em: EntityManager) => {
      const amtCents = ledgerAmountCents(input.amount);
      const amount = centsBigIntToString(amtCents, 2);
      const wallet = await this.lockWallet(em, input.userId);
      const frozenCents = balanceToCents(wallet.frozenBalance);
      if (frozenCents < amtCents) {
        throw new WalletInsufficientBalanceException();
      }
      wallet.frozenBalance = centsBigIntToString(
        subCents(frozenCents, amtCents),
        2,
      );
      wallet.availableBalance = centsBigIntToString(
        addCents(balanceToCents(wallet.availableBalance), amtCents),
        2,
      );
      await em.getRepository(Wallet).save(wallet);
      return this.appendTx(em, {
        wallet,
        direction: WalletTxDirection.IN,
        reason: input.reason,
        amount,
        counterpartyUserId: input.counterpartyUserId,
        refType: input.refType,
        refId: input.refId,
        meta: input.meta,
      });
    };
    if (manager) return run(manager);
    return this.wallets.manager.transaction(run);
  }

  /** Complete withdraw: drop frozen only. */
  async completeFrozen(
    input: LedgerCreditInput,
    manager?: EntityManager,
  ): Promise<WalletTransaction> {
    const run = async (em: EntityManager) => {
      const amtCents = ledgerAmountCents(input.amount);
      const amount = centsBigIntToString(amtCents, 2);
      const wallet = await this.lockWallet(em, input.userId);
      const frozenCents = balanceToCents(wallet.frozenBalance);
      if (frozenCents < amtCents) {
        throw new WalletInsufficientBalanceException();
      }
      wallet.frozenBalance = centsBigIntToString(
        subCents(frozenCents, amtCents),
        2,
      );
      await em.getRepository(Wallet).save(wallet);
      return this.appendTx(em, {
        wallet,
        direction: WalletTxDirection.OUT,
        reason: input.reason,
        amount,
        counterpartyUserId: input.counterpartyUserId,
        refType: input.refType,
        refId: input.refId,
        meta: input.meta,
      });
    };
    if (manager) return run(manager);
    return this.wallets.manager.transaction(run);
  }

  async transferP2P(input: {
    fromUserId: string;
    toUserId: string;
    amount: number | string;
  }): Promise<{ outTx: WalletTransaction; inTx: WalletTransaction }> {
    const amount = centsBigIntToString(ledgerAmountCents(input.amount), 2);
    return this.wallets.manager.transaction(async (em) => {
      await this.ensureWallet(input.fromUserId, em);
      await this.ensureWallet(input.toUserId, em);

      // Lock in deterministic order to avoid deadlocks
      const first =
        input.fromUserId < input.toUserId
          ? input.fromUserId
          : input.toUserId;
      const second =
        input.fromUserId < input.toUserId
          ? input.toUserId
          : input.fromUserId;
      await this.lockWallet(em, first);
      await this.lockWallet(em, second);

      const pairId = randomUUID();

      const outTx = await this.debitAvailable(
        {
          userId: input.fromUserId,
          amount,
          reason: WalletTxReason.P2P,
          counterpartyUserId: input.toUserId,
          refType: 'wallet_tx',
          refId: pairId,
        },
        em,
      );
      const inTx = await this.credit(
        {
          userId: input.toUserId,
          amount,
          reason: WalletTxReason.P2P,
          counterpartyUserId: input.fromUserId,
          refType: 'wallet_tx',
          refId: pairId,
        },
        em,
      );
      return { outTx, inTx };
    });
  }
}
