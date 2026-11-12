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
  WalletNotFoundException,
} from '../../common/errors/domain.exceptions';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';

function money(n: number | string): string {
  return Number(n).toFixed(2);
}

/**
 * Ledger-level guard (the HTTP DTOs only protect the API edge): reject
 * NaN/Infinity and negative amounts, which would otherwise corrupt balances
 * or invert a debit into a credit. Zero is allowed on purpose: commission
 * credits can legitimately round to 0.00 points and must keep working.
 */
function ledgerAmount(n: number | string): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) {
    throw new WalletAmountInvalidException();
  }
  return money(v);
}

function asNum(v: string | number): number {
  return typeof v === 'number' ? v : Number(v);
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
      availableBalance: money(0),
      frozenBalance: money(0),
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
      const amount = ledgerAmount(input.amount);
      await this.ensureWallet(input.userId, em);
      const wallet = await this.lockWallet(em, input.userId);
      wallet.availableBalance = money(
        asNum(wallet.availableBalance) + asNum(amount),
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
      const amount = ledgerAmount(input.amount);
      const wallet = await this.lockWallet(em, input.userId);
      if (asNum(wallet.availableBalance) < asNum(amount)) {
        throw new WalletInsufficientBalanceException();
      }
      wallet.availableBalance = money(
        asNum(wallet.availableBalance) - asNum(amount),
      );
      if (input.freeze) {
        wallet.frozenBalance = money(
          asNum(wallet.frozenBalance) + asNum(amount),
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
      const amount = ledgerAmount(input.amount);
      const wallet = await this.lockWallet(em, input.userId);
      if (asNum(wallet.frozenBalance) < asNum(amount)) {
        throw new WalletInsufficientBalanceException();
      }
      wallet.frozenBalance = money(asNum(wallet.frozenBalance) - asNum(amount));
      wallet.availableBalance = money(
        asNum(wallet.availableBalance) + asNum(amount),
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
      const amount = ledgerAmount(input.amount);
      const wallet = await this.lockWallet(em, input.userId);
      if (asNum(wallet.frozenBalance) < asNum(amount)) {
        throw new WalletInsufficientBalanceException();
      }
      wallet.frozenBalance = money(asNum(wallet.frozenBalance) - asNum(amount));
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
    const amount = ledgerAmount(input.amount);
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
