import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import {
  WalletPinInvalidException,
  WalletPinRequiredException,
  WalletRecipientNotFoundException,
  WalletTransferSelfException,
} from '../../common/errors/domain.exceptions';
import { PasswordService } from '../auth/password.service';
import { OtpService } from '../auth/otp.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { UsersService } from '../users/users.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';
import { Wallet } from './entities/wallet.entity';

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
    @InjectRepository(WalletTransaction)
    private readonly txs: Repository<WalletTransaction>,
  ) {}

  async getMyWallet(userId: string) {
    const wallet = await this.ledger.ensureWallet(userId);
    return this.toWalletDto(wallet);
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
    const ok = await this.password.verify(dbUser.walletPinHash, pin);
    if (!ok) throw new WalletPinInvalidException();
  }

  async previewTransfer(
    actorId: string,
    input: { email?: string; userId?: string },
  ) {
    const recipient = await this.resolveRecipient(input);
    if (recipient.id === actorId) {
      throw new WalletTransferSelfException();
    }
    return {
      userId: recipient.id,
      email: recipient.email,
      fullName: recipient.fullName,
    };
  }

  async transfer(
    actor: AuthUser,
    input: {
      email?: string;
      userId?: string;
      amount: number;
      pin: string;
    },
  ) {
    await this.assertPin(actor.id, input.pin);
    const recipient = await this.resolveRecipient(input);
    if (recipient.id === actor.id) {
      throw new WalletTransferSelfException();
    }
    const amount = Number(input.amount).toFixed(2);
    const result = await this.ledger.transferP2P({
      fromUserId: actor.id,
      toUserId: recipient.id,
      amount: input.amount,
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
        `You sent ${amount} USD to ${recipient.email}.`,
      ),
      this.notify.toUser(
        recipient.id,
        'Transfer received',
        `You received ${amount} USD from ${senderLabel}.`,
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

  private async resolveRecipient(input: {
    email?: string;
    userId?: string;
  }) {
    if (input.userId) {
      try {
        return await this.users.findByIdOrFail(input.userId);
      } catch {
        throw new WalletRecipientNotFoundException();
      }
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
