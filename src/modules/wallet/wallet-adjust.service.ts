import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import {
  WalletAdjustInvalidException,
} from '../../common/errors/domain.exceptions';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import {
  centsBigIntToString,
  parseStrictDecimalString,
  wholeText,
} from '../../common/money/money.util';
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
    input: { userId: string; amount: number | string; note?: string },
  ) {
    const parsed = parseStrictDecimalString(input.amount, {
      allowZero: false,
      allowNegative: true,
      maxDecimals: 2,
      wholeOnly: true,
      minValue: '-1000000',
      maxValue: '1000000',
    });
    if (!parsed.ok) {
      throw new WalletAdjustInvalidException();
    }
    await this.users.findByIdOrFail(input.userId);
    await this.ledger.ensureWallet(input.userId);

    const isCredit = parsed.scaled > 0n;
    const abs = centsBigIntToString(isCredit ? parsed.scaled : -parsed.scaled, 2);
    const signedStr = parsed.canonical;
    const tx =
      isCredit
        ? await this.ledger.credit({
            userId: input.userId,
            amount: abs,
            reason: WalletTxReason.ADJUST,
            refType: 'admin_adjust',
            refId: actor.id,
            meta: { note: input.note ?? null, signedAmount: signedStr },
          })
        : await this.ledger.debitAvailable({
            userId: input.userId,
            amount: abs,
            reason: WalletTxReason.ADJUST,
            refType: 'admin_adjust',
            refId: actor.id,
            meta: { note: input.note ?? null, signedAmount: signedStr },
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
        amount: signedStr,
        note: input.note ?? null,
      },
    });

    await this.notify.toUser(
      input.userId,
      'Wallet balance adjusted',
      isCredit
        ? `Admin credited +${wholeText(abs)} points to your wallet.${input.note ? ` Note: ${input.note}` : ''}`
        : `Admin debited −${wholeText(abs)} points from your wallet.${input.note ? ` Note: ${input.note}` : ''}`,
      NotificationType.WALLET_ADJUSTED,
      { amount: signedStr, walletTransactionId: tx.id },
    );

    const wallet = await this.ledger.getWalletOrFail(input.userId);
    return {
      message: 'Wallet adjusted',
      data: {
        txId: tx.id,
        userId: input.userId,
        amount: signedStr,
        availableBalance: wallet.availableBalance,
        frozenBalance: wallet.frozenBalance,
      },
    };
  }
}
