import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import {
  MlmReferralRateInvalidException,
  ReferrerInvalidException,
  ReferrerNotFoundException,
  WalletAdjustInvalidException,
} from '../../common/errors/domain.exceptions';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';

@Injectable()
export class WalletAdjustService {
  constructor(
    private readonly ledger: WalletLedgerService,
    private readonly users: UsersService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async adjust(
    actor: AuthUser,
    input: { userId: string; amount: number; note?: string },
  ) {
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount === 0) {
      throw new WalletAdjustInvalidException();
    }
    await this.users.findByIdOrFail(input.userId);
    await this.ledger.ensureWallet(input.userId);

    const abs = Math.abs(amount).toFixed(2);
    const tx =
      amount > 0
        ? await this.ledger.credit({
            userId: input.userId,
            amount: abs,
            reason: WalletTxReason.ADJUST,
            refType: 'admin_adjust',
            refId: actor.id,
            meta: { note: input.note ?? null, signedAmount: amount },
          })
        : await this.ledger.debitAvailable({
            userId: input.userId,
            amount: abs,
            reason: WalletTxReason.ADJUST,
            refType: 'admin_adjust',
            refId: actor.id,
            meta: { note: input.note ?? null, signedAmount: amount },
          });

    this.audit.info({
      action: 'admin.wallet.adjust',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'wallet_transaction',
      resourceId: tx.id,
      meta: {
        userId: input.userId,
        amount: amount.toFixed(2),
        note: input.note ?? null,
      },
    });

    await this.notify.toUser(
      input.userId,
      'Wallet balance adjusted',
      amount > 0
        ? `Admin credited +${abs} PTS to your wallet.${input.note ? ` Note: ${input.note}` : ''}`
        : `Admin debited −${abs} PTS from your wallet.${input.note ? ` Note: ${input.note}` : ''}`,
      NotificationType.WALLET_ADJUSTED,
      { amount: amount.toFixed(2), walletTransactionId: tx.id },
    );

    const wallet = await this.ledger.getWalletOrFail(input.userId);
    return {
      message: 'Wallet adjusted',
      data: {
        txId: tx.id,
        userId: input.userId,
        amount: amount.toFixed(2),
        availableBalance: wallet.availableBalance,
        frozenBalance: wallet.frozenBalance,
      },
    };
  }
}
