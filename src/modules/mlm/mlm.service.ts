import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import {
  MLM_NETWORK_MAX_DEPTH,
  MLM_NETWORK_MAX_NODES,
  REFERRAL_CODE_LENGTH,
} from '../../common/constants/wallet.constants';
import { CommissionLedgerStatus } from '../../common/constants/commission.constants';
import {
  ForbiddenActionException,
  MlmTreeTooLargeException,
  ReferrerInvalidException,
} from '../../common/errors/domain.exceptions';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { UsersService } from '../users/users.service';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { MlmClosureService } from './mlm-closure.service';

@Injectable()
export class MlmService {
  constructor(
    @InjectRepository(CommissionLedger)
    private readonly commissionRepo: Repository<CommissionLedger>,
    private readonly closure: MlmClosureService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
    private readonly walletLedger: WalletLedgerService,
  ) {}

  /**
   * Legacy accounts (registered before MLM) may lack referralCode / wallet / closure.
   * Lazily backfill on first referral-link fetch.
   */
  async getReferralLink(userId: string) {
    let user = await this.users.findByIdOrFail(userId);

    if (!user.referralCode) {
      const referralCode = await this.allocateReferralCode();
      user = await this.users.updateReferralCode(userId, referralCode);
    }

    await this.walletLedger.ensureWallet(userId);
    const hasSelf = await this.closure.hasSelfRow(userId);
    if (!hasSelf) {
      await this.closure.syncOnRegister(userId, user.referrerId);
    }

    const code = user.referralCode!;
    const base = this.config.get<string>('frontendUrl') ?? 'http://localhost:3001';
    const url = `${base.replace(/\/$/, '')}/register?ref=${code}`;
    return {
      referralCode: code,
      referralLink: url,
    };
  }

  private async allocateReferralCode(): Promise<string> {
    for (let i = 0; i < 10; i++) {
      const code = randomBytes(Math.ceil(REFERRAL_CODE_LENGTH / 2))
        .toString('hex')
        .slice(0, REFERRAL_CODE_LENGTH)
        .toUpperCase();
      const existing = await this.users.findByReferralCode(code);
      if (!existing) return code;
    }
    throw new ReferrerInvalidException('Failed to allocate referral code');
  }

  async getNetworkTree(
    actor: AuthUser,
    query: { userId?: string; maxDepth?: number; limit?: number },
  ) {
    const maxDepth = Math.min(
      query.maxDepth ?? MLM_NETWORK_MAX_DEPTH,
      MLM_NETWORK_MAX_DEPTH,
    );
    const limit = Math.min(
      query.limit ?? MLM_NETWORK_MAX_NODES,
      MLM_NETWORK_MAX_NODES,
    );

    let rootUserId = actor.id;
    if (query.userId && query.userId !== actor.id) {
      const scope = resolvePermissionScope(
        actor.roles,
        Permission.VIEW_MLM_TREE,
      );
      if (scope !== PermissionScope.ALL) {
        throw new ForbiddenActionException(
          'Not allowed to view another user network tree',
        );
      }
      rootUserId = query.userId;
      await this.users.findByIdOrFail(rootUserId);
    }

    // BR_02: non-ALL actors only see own downline (already enforced by root)
    const total = await this.closure.countDownline(rootUserId, maxDepth);
    if (total > MLM_NETWORK_MAX_NODES && limit >= MLM_NETWORK_MAX_NODES) {
      // Still return truncated; flag overflow
    }

    const rows = await this.closure.listDownline(rootUserId, {
      maxDepth,
      limit,
    });
    if (rows.length >= MLM_NETWORK_MAX_NODES && total > rows.length) {
      throw new MlmTreeTooLargeException();
    }

    const userIds = [...new Set(rows.map((r) => r.descendantId))];
    // Include root user in the lookup
    const allUserIds = [rootUserId, ...userIds];
    const users = await this.users.findByIds(allUserIds);
    const byId = new Map(users.map((u) => [u.id, u]));

    // Fetch total credited earnings for all users in the tree (including root)
    const { earned: earningsMap, pending: pendingMap } =
      await this.getEarningsBulk(allUserIds);

    // Build nodes — start with root user at depth 0
    const rootUser = byId.get(rootUserId);
    const nodes = [
      {
        userId: rootUserId,
        depth: 0,
        email: rootUser?.email ?? null,
        fullName: rootUser?.fullName ?? null,
        mlmRank: rootUser?.mlmRank ?? null,
        referrerId: rootUser?.referrerId ?? null,
        totalEarnings: earningsMap.get(rootUserId) ?? '0.00',
        pendingAmount: pendingMap.get(rootUserId) ?? '0.00',
      },
      ...rows.map((r) => {
        const u = byId.get(r.descendantId);
        return {
          userId: r.descendantId,
          depth: r.depth,
          email: u?.email ?? null,
          fullName: u?.fullName ?? null,
          mlmRank: u?.mlmRank ?? null,
          referrerId: u?.referrerId ?? null,
          totalEarnings: earningsMap.get(r.descendantId) ?? '0.00',
          pendingAmount: pendingMap.get(r.descendantId) ?? '0.00',
        };
      }),
    ];

    return {
      rootUserId,
      maxDepth,
      truncated: total > nodes.length,
      totalDownline: total,
      nodes,
    };
  }

  /**
   * Admin-only: get full relationship tree for a user.
   * Returns upline (ancestors) and downline (descendants).
   * The "focusUserId" is the user being inspected — placed at depth=0.
   * Upline nodes have negative depth (e.g. -1 = direct parent, -2 = grandparent).
   * Downline nodes have positive depth (1 = F1, 2 = F2, ...).
   */
  async getFullTree(
    focusUserId: string,
    query: { maxDepth?: number; limit?: number },
  ) {
    const maxDepth = Math.min(query.maxDepth ?? 20, MLM_NETWORK_MAX_DEPTH);
    const limit = Math.min(query.limit ?? 500, MLM_NETWORK_MAX_NODES);

    await this.users.findByIdOrFail(focusUserId);

    // Get upline (ancestors)
    const uplineRows = await this.closure.listUpline(focusUserId, {
      maxDepth,
      limit: 50,
    });

    // Get downline (descendants)
    const downlineRows = await this.closure.listDownline(focusUserId, {
      maxDepth,
      limit,
    });

    // Collect all user IDs
    const allUserIds = new Set<string>([focusUserId]);
    for (const r of uplineRows) allUserIds.add(r.ancestorId);
    for (const r of downlineRows) allUserIds.add(r.descendantId);

    const users = await this.users.findByIds([...allUserIds]);
    const byId = new Map(users.map((u) => [u.id, u]));

    // Fetch total credited earnings for all users
    const { earned: earningsMap, pending: pendingMap } =
      await this.getEarningsBulk([...allUserIds]);

    // Build nodes: upline with negative depth, focus at 0, downline positive
    const nodes: Array<{
      userId: string;
      depth: number;
      email: string | null;
      fullName: string | null;
      mlmRank: number | null;
      referrerId: string | null;
      totalEarnings: string;
      pendingAmount: string;
    }> = [];

    // Add upline nodes (negative depth)
    for (const r of uplineRows) {
      const u = byId.get(r.ancestorId);
      nodes.push({
        userId: r.ancestorId,
        depth: -r.depth,
        email: u?.email ?? null,
        fullName: u?.fullName ?? null,
        mlmRank: u?.mlmRank ?? null,
        referrerId: u?.referrerId ?? null,
        totalEarnings: earningsMap.get(r.ancestorId) ?? '0.00',
        pendingAmount: pendingMap.get(r.ancestorId) ?? '0.00',
      });
    }

    // Add focus user at depth 0
    const focusUser = byId.get(focusUserId);
    nodes.push({
      userId: focusUserId,
      depth: 0,
      email: focusUser?.email ?? null,
      fullName: focusUser?.fullName ?? null,
      mlmRank: focusUser?.mlmRank ?? null,
      referrerId: focusUser?.referrerId ?? null,
      totalEarnings: earningsMap.get(focusUserId) ?? '0.00',
      pendingAmount: pendingMap.get(focusUserId) ?? '0.00',
    });

    // Add downline nodes (positive depth)
    for (const r of downlineRows) {
      const u = byId.get(r.descendantId);
      nodes.push({
        userId: r.descendantId,
        depth: r.depth,
        email: u?.email ?? null,
        fullName: u?.fullName ?? null,
        mlmRank: u?.mlmRank ?? null,
        referrerId: u?.referrerId ?? null,
        totalEarnings: earningsMap.get(r.descendantId) ?? '0.00',
        pendingAmount: pendingMap.get(r.descendantId) ?? '0.00',
      });
    }

    return {
      focusUserId,
      maxDepth,
      totalUpline: uplineRows.length,
      totalDownline: downlineRows.length,
      nodes,
    };
  }

  /**
   * Bulk-fetch commission totals per user (TWD ledger amounts).
   * `earned` = CREDITED only (meaning unchanged); `pending` = PENDING held
   * commissions (COMMISSION_PAYOUT_HOLD) counted separately (M4).
   */
  private async getEarningsBulk(userIds: string[]): Promise<{
    earned: Map<string, string>;
    pending: Map<string, string>;
  }> {
    const earned = new Map<string, string>();
    const pending = new Map<string, string>();
    if (userIds.length === 0) return { earned, pending };

    const rows = await this.commissionRepo
      .createQueryBuilder('c')
      .select('c.beneficiary_user_id', 'userId')
      .addSelect(
        `COALESCE(SUM(CASE WHEN c.status = :credited THEN c.payout_amount ELSE 0 END), 0)`,
        'earned',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN c.status = :pending THEN c.payout_amount ELSE 0 END), 0)`,
        'pending',
      )
      .where('c.beneficiary_user_id IN (:...userIds)', { userIds })
      .andWhere('c.status IN (:...statuses)', {
        statuses: [
          CommissionLedgerStatus.CREDITED,
          CommissionLedgerStatus.PENDING,
        ],
      })
      .setParameters({
        credited: CommissionLedgerStatus.CREDITED,
        pending: CommissionLedgerStatus.PENDING,
      })
      .groupBy('c.beneficiary_user_id')
      .getRawMany<{ userId: string; earned: string; pending: string }>();

    for (const row of rows) {
      earned.set(row.userId, Number(row.earned).toFixed(2));
      pending.set(row.userId, Number(row.pending).toFixed(2));
    }
    return { earned, pending };
  }
}
