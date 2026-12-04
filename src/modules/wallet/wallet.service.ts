import { maskEmail, maskName } from '../../common/pii-mask';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import {
  MLM_NETWORK_MAX_DEPTH,
  MLM_NETWORK_MAX_NODES,
} from '../../common/constants/wallet.constants';
import { UserStatus } from '../../common/constants/user-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import {
  centsBigIntToString,
  parseDecimalToCentsBigInt,
} from '../../common/money/money.util';
import {
  WalletAmountInvalidException,
  WalletPinInvalidException,
  WalletPinRequiredException,
  WalletRecipientNotFoundException,
  WalletRecipientUseEmailException,
  WalletTransferNotMultipleException,
  WalletTransferSelfException,
  WalletNegativeBalanceException,
} from '../../common/errors/domain.exceptions';
import { PasswordService } from '../auth/password.service';
import { OtpService } from '../auth/otp.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { UsersService } from '../users/users.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';
import { Wallet } from './entities/wallet.entity';
import { wholeText } from '../../common/money/money.util';

const TRANSFER_STEP_CENTS = 100_000n; // 1000 points

@Injectable()
export class WalletService {
  constructor(
    private readonly ledger: WalletLedgerService,
    private readonly users: UsersService,
    private readonly password: PasswordService,
    private readonly otp: OtpService,
    private readonly mail: MailService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
    private readonly closure: MlmClosureService,
    @InjectRepository(WalletTransaction)
    private readonly txs: Repository<WalletTransaction>,
    private readonly financeConfig: FinanceConfigService,
    private readonly attempts: AttemptLimiterService,
  ) {}

  async getMyWallet(userId: string) {
    const wallet = await this.ledger.ensureWallet(userId);
    const dto = this.toWalletDto(wallet);
    const pointUsdValue = await this.financeConfig.getPointUsdValue();
    return { ...dto, pointUsdValue: String(pointUsdValue) };
  }

  async listTransactions(
    userId: string,
    pagination: PaginationInput,
  ): Promise<PaginatedResult<WalletTransaction>> {
    await this.ledger.ensureWallet(userId);
    const { skip, take } = getSkipTake(pagination);
    const [items, total] = await this.txs.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
    return {
      items,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  async requestPinOtp(user: AuthUser) {
    const dbUser = await this.users.findByIdOrFail(user.id);
    const otp = this.otp.generateCode();
    await this.otp.saveWalletPinOtp(user.id, otp);
    await this.mail.send({
      template: 'OTP_WALLET_PIN',
      to: dbUser.email,
      variables: {
        code: otp,
        ttlMinutes: String(this.otp.getTtlMinutes()),
      },
    });
    this.audit.info({
      action: 'wallet.pin.request_otp',
      outcome: 'success',
      actorId: user.id,
      actorEmail: user.email,
      resourceType: 'user',
      resourceId: user.id,
    });
    return {
      message: 'OTP has been sent to your email',
      data: null,
    };
  }

  async confirmPin(
    user: AuthUser,
    input: { otp: string; pin: string; confirmPin: string },
  ) {
    if (input.pin !== input.confirmPin) {
      throw new WalletPinInvalidException();
    }
    if (!/^\d{6}$/.test(input.pin)) {
      throw new WalletPinInvalidException();
    }
    await this.otp.verifyWalletPinOtp(user.id, input.otp);
    const pinHash = await this.password.hash(input.pin);
    await this.users.updateWalletPinHash(user.id, pinHash);
    await this.otp.clearWalletPinOtp(user.id);
    this.audit.info({
      action: 'wallet.pin.set',
      outcome: 'success',
      actorId: user.id,
      actorEmail: user.email,
      resourceType: 'user',
      resourceId: user.id,
    });
    await this.notify.toUser(
      user.id,
      'Wallet PIN updated',
      'Your wallet PIN has been set successfully.',
      NotificationType.WALLET_PIN_UPDATED,
    );
    return {
      message: 'Wallet PIN updated',
      data: { pinSet: true },
    };
  }

  async assertPin(userId: string, pin: string): Promise<void> {
    const dbUser = await this.users.findByIdOrFail(userId);
    if (!dbUser.walletPinHash) {
      throw new WalletPinRequiredException();
    }
    const attempt = await this.attempts.begin('wallet-pin', userId);
    const ok = await this.password.verify(dbUser.walletPinHash, pin);
    await this.attempts.finish('wallet-pin', userId, ok, attempt, {
      actorId: userId,
    });
    if (!ok) throw new WalletPinInvalidException();
  }

  async previewTransfer(
    actorId: string,
    input: { email?: string; userId?: string },
  ) {
    const recipient = await this.resolveRecipient(actorId, input);
    if (recipient.id === actorId) {
      throw new WalletTransferSelfException();
    }
    // N9: the caller already knows the email they typed or the downline row
    // they picked; do not echo identity for arbitrary ACTIVE emails.
    const inNetwork = await this.closure.isDescendantOf(actorId, recipient.id);
    return {
      userId: inNetwork ? recipient.id : null,
      maskedEmail: maskEmail(recipient.email),
      maskedName: maskName(recipient.fullName),
      inNetwork,
    };
  }

  /**
   * Downline contacts for P2P picker (ACTIVE only).
   * Outside network → FE uses email + preview, not this list.
   */
  async listTransferRecipients(
    actorId: string,
    query: { q?: string; maxDepth?: number; limit?: number },
  ) {
    const maxDepth = Math.min(
      query.maxDepth ?? MLM_NETWORK_MAX_DEPTH,
      MLM_NETWORK_MAX_DEPTH,
    );
    const limit = Math.min(
      query.limit ?? MLM_NETWORK_MAX_NODES,
      MLM_NETWORK_MAX_NODES,
    );
    const rows = await this.closure.listDownline(actorId, { maxDepth, limit });
    const users = await this.users.findByIds(rows.map((r) => r.descendantId));
    const byId = new Map(users.map((u) => [u.id, u]));
    const q = query.q?.trim().toLowerCase() ?? '';

    const items = rows
      .map((r) => {
        const u = byId.get(r.descendantId);
        if (!u || u.status !== UserStatus.ACTIVE) return null;
        if (u.id === actorId) return null;
        if (q) {
          const hay = `${u.email} ${u.fullName ?? ''}`.toLowerCase();
          if (!hay.includes(q)) return null;
        }
        return {
          userId: u.id,
          email: u.email,
          fullName: u.fullName,
          mlmRank: u.mlmRank,
          depth: r.depth,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return {
      maxDepth,
      total: items.length,
      items,
    };
  }

  async transfer(
    actor: AuthUser,
    input: {
      email?: string;
      userId?: string;
      amount: number | string;
      pin: string;
    },
  ) {
    // MQ-04: refused before the PIN check, so a blocked attempt does not spend PIN tries (the ledger guards the race)
    const own = await this.ledger.ensureWallet(actor.id);
    if (own?.availableBalance?.startsWith('-')) throw new WalletNegativeBalanceException();
    // MQ-06: points are sent in steps of 1000; checked before the PIN so a wrong amount does not spend PIN tries
    const amountCents = parseDecimalToCentsBigInt(input.amount, 2);
    if (amountCents <= 0n) {
      throw new WalletAmountInvalidException();
    }
    if (amountCents % TRANSFER_STEP_CENTS !== 0n) {
      throw new WalletTransferNotMultipleException();
    }
    await this.assertPin(actor.id, input.pin);
    const recipient = await this.resolveRecipient(actor.id, input);
    if (recipient.id === actor.id) {
      throw new WalletTransferSelfException();
    }
    const amount = centsBigIntToString(amountCents, 2);
    const result = await this.ledger.transferP2P({
      fromUserId: actor.id,
      toUserId: recipient.id,
      amount,
    });

    this.audit.info({
      action: 'wallet.transfer',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'wallet_transaction',
      resourceId: result.outTx.id,
      meta: {
        toUserId: recipient.id,
        amount,
        inTxId: result.inTx.id,
      },
    });

    const senderLabel = actor.email ?? actor.id;
    await Promise.all([
      this.notify.toUser(
        actor.id,
        'Transfer sent',
        `You sent ${wholeText(amount)} points to ${recipient.email}.`,
        NotificationType.WALLET_TRANSFER_SENT,
        { amount, counterpartUserId: recipient.id },
      ),
      this.notify.toUser(
        recipient.id,
        'Transfer received',
        `You received ${wholeText(amount)} points from ${senderLabel}.`,
        NotificationType.WALLET_TRANSFER_RECEIVED,
        { amount, counterpartUserId: actor.id },
      ),
    ]);

    return {
      message: 'Transfer successful',
      data: {
        outTxId: result.outTx.id,
        inTxId: result.inTx.id,
        amount,
        recipient: {
          userId: recipient.id,
          email: recipient.email,
          fullName: recipient.fullName,
        },
      },
    };
  }

  /**
   * - email → any ACTIVE user (out-of-network OK)
   * - userId → ACTIVE downline only (picker); else WALLET_RECIPIENT_USE_EMAIL
   */
  private async resolveRecipient(
    actorId: string,
    input: { email?: string; userId?: string },
  ) {
    if (input.userId) {
      let user;
      try {
        user = await this.users.findByIdOrFail(input.userId);
      } catch {
        throw new WalletRecipientNotFoundException();
      }
      if (user.status !== UserStatus.ACTIVE) {
        throw new WalletRecipientNotFoundException();
      }
      if (user.id === actorId) {
        throw new WalletTransferSelfException();
      }
      const inNetwork = await this.closure.isDescendantOf(actorId, user.id);
      if (!inNetwork) {
        throw new WalletRecipientUseEmailException();
      }
      return user;
    }
    if (input.email) {
      const user = await this.users.findActiveByEmail(input.email.toLowerCase());
      if (!user) throw new WalletRecipientNotFoundException();
      return user;
    }
    throw new WalletRecipientNotFoundException();
  }

  toWalletDto(wallet: Wallet) {
    return {
      id: wallet.id,
      userId: wallet.userId,
      availableBalance: wallet.availableBalance,
      frozenBalance: wallet.frozenBalance,
      currency: wallet.currency,
      updatedAt: wallet.updatedAt,
    };
  }
}
