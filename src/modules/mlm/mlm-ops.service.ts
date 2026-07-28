import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import {
  MlmReferralRateInvalidException,
  ReferrerInvalidException,
  ReferrerNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { MlmClosureService } from './mlm-closure.service';

@Injectable()
export class MlmOpsService {
  constructor(
    private readonly users: UsersService,
    private readonly closure: MlmClosureService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async setReferrer(
    actor: AuthUser,
    userId: string,
    referrerId: string | null,
  ) {
    const user = await this.users.findByIdOrFail(userId);
    if (referrerId === userId) {
      throw new ReferrerInvalidException('Cannot set self as referrer');
    }
    if (referrerId) {
      const referrer = await this.users.findById(referrerId);
      if (!referrer) throw new ReferrerNotFoundException();
      if (await this.closure.isDescendantOf(userId, referrerId)) {
        throw new ReferrerInvalidException(
          'Cannot set referrer inside this user downline (cycle)',
        );
      }
    }

    const previous = user.referrerId;
    try {
      await this.closure.reparent(userId, referrerId);
    } catch (err) {
      throw new ReferrerInvalidException(
        err instanceof Error ? err.message : 'Invalid referrer change',
      );
    }
    const updated = await this.users.updateReferrerId(userId, referrerId);

    this.audit.info({
      action: 'admin.mlm.referrer.set',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'user',
      resourceId: userId,
      meta: { previousReferrerId: previous, referrerId },
    });

    await this.notify.toUser(
      userId,
      'Referrer updated',
      referrerId
        ? 'Your MLM upline (referrer) was updated by an admin.'
        : 'Your MLM referrer was cleared by an admin.',
      NotificationType.MLM_REFERRER_UPDATED,
      { userId, referrerId: referrerId ?? '' },
    );
    if (referrerId) {
      await this.notify.toUser(
        referrerId,
        'New downline assigned',
        `${updated.email} was attached under your referral network.`,
        NotificationType.MLM_DOWNLINE_ASSIGNED,
        { downlineUserId: updated.id },
      );
    }

    return {
      message: 'Referrer updated',
      data: {
        userId: updated.id,
        email: updated.email,
        referrerId: updated.referrerId,
      },
    };
  }

  async setReferralRateOverride(
    actor: AuthUser,
    userId: string,
    ratePercent: number | null,
  ) {
    await this.users.findByIdOrFail(userId);
    let stored: string | null = null;
    if (ratePercent !== null && ratePercent !== undefined) {
      if (
        !Number.isFinite(ratePercent) ||
        ratePercent < 0 ||
        ratePercent > 10
      ) {
        throw new MlmReferralRateInvalidException();
      }
      stored = Number(ratePercent).toFixed(4);
    }

    const updated = await this.users.updateReferralRateOverride(userId, stored);

    this.audit.info({
      action: 'admin.mlm.referral_rate.set',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'user',
      resourceId: userId,
      meta: { referralRateOverride: stored },
    });

    await this.notify.toUser(
      userId,
      'Referral rate updated',
      stored === null
        ? 'Your personal referral rate override was cleared (rank default applies).'
        : `Your personal referral rate is now ${stored}% (capped at 10%).`,
      NotificationType.MLM_REFERRAL_RATE_UPDATED,
      { referralRate: stored ?? '' },
    );

    return {
      message: 'Referral rate override updated',
      data: {
        userId: updated.id,
        email: updated.email,
        referralRateOverride: updated.referralRateOverride,
        mlmRank: updated.mlmRank,
      },
    };
  }
}
