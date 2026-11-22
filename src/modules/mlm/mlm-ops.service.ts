import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { UserStatus } from '../../common/constants/user-status';
import { NotificationType } from '../../common/constants/notification-type';
import {
  MlmReferralRateOverrideDisabledException,
  ReferrerInvalidException,
  ReferrerNotFoundException,
  SubAccountReparentForbiddenException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { ClosureCycleError, MLM_TREE_LOCK_KEY, MlmClosureService } from './mlm-closure.service';

@Injectable()
export class MlmOpsService {
  constructor(
    private readonly users: UsersService,
    private readonly closure: MlmClosureService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async setReferrer(
    actor: AuthUser,
    userId: string,
    referrerId: string | null,
  ) {
    const user = await this.users.findByIdOrFail(userId);
    // C4 (D-C4-6): the referrer of a sub-account is its owner, for good (parent_account_id never changes)
    if (user.parentAccountId) {
      throw new SubAccountReparentForbiddenException();
    }
    if (referrerId === userId) {
      throw new ReferrerInvalidException('Cannot set self as referrer');
    }
    if (referrerId) {
      const referrer = await this.users.findById(referrerId);
      if (!referrer || referrer.status === UserStatus.DELETED) throw new ReferrerNotFoundException();
      // C4: a target must be an ACTIVE account: an unclaimed sub-account nobody can log in to must never earn from a downline
      if (referrer.status !== UserStatus.ACTIVE) {
        throw new ReferrerInvalidException('The referrer must be an active account');
      }
      if (await this.closure.isDescendantOf(userId, referrerId)) {
        throw new ReferrerInvalidException(
          'Cannot set referrer inside this user downline (cycle)',
        );
      }
    }

    let previous: string | null = null;
    // C4: one transaction under the exclusive tree lock. The cycle check, the target check and the "previous referrer" of
    // the audit line are all read INSIDE it, so concurrent moves cannot pass each other or report a stale value.
    // Only a cycle is the caller's mistake (400); a deadlock, timeout or lost connection is rethrown as it is.
    try {
      await this.dataSource.transaction(async (m) => {
        await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [MLM_TREE_LOCK_KEY]);
        const [cur] = (await m.query('SELECT referrer_id, status FROM users WHERE id = $1', [userId])) as Array<{
          referrer_id: string | null;
          status: string;
        }>;
        if (!cur || cur.status === 'DELETED') throw new UserNotFoundException();
        previous = cur.referrer_id;
        if (referrerId) {
          const [ref] = (await m.query('SELECT status FROM users WHERE id = $1', [referrerId])) as Array<{ status: string }>;
          if (!ref || ref.status === 'DELETED') throw new ReferrerNotFoundException();
          if (ref.status !== 'ACTIVE') throw new ReferrerInvalidException('The referrer must be an active account');
        }
        if (referrerId && (await this.closure.isDescendantOf(userId, referrerId, m))) {
          throw new ReferrerInvalidException(
            'Cannot set referrer inside this user downline (cycle)',
          );
        }
        await this.closure.reparent(userId, referrerId, m);
        await m.query('UPDATE users SET referrer_id = $2 WHERE id = $1', [userId, referrerId]);
      });
    } catch (err) {
      if (err instanceof ClosureCycleError) throw new ReferrerInvalidException(err.message);
      throw err;
    }
    const updated = await this.users.findByIdOrFail(userId);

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
    _ratePercent: number | null,
  ) {
    await this.users.findByIdOrFail(userId);
    this.audit.info({
      action: 'admin.mlm.referral_rate.set',
      outcome: 'denied',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'user',
      resourceId: userId,
      meta: { reason: 'REF-002_override_disabled' },
    });
    throw new MlmReferralRateOverrideDisabledException();
  }
}
