import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import {
  MLM_NETWORK_MAX_DEPTH,
  MLM_NETWORK_MAX_NODES,
  REFERRAL_CODE_LENGTH,
} from '../../common/constants/wallet.constants';
import {
  ForbiddenActionException,
  MlmTreeTooLargeException,
  ReferrerInvalidException,
} from '../../common/errors/domain.exceptions';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { MlmClosureService } from './mlm-closure.service';

@Injectable()
export class MlmService {
  constructor(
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
    const users = await this.users.findByIds(userIds);
    const byId = new Map(users.map((u) => [u.id, u]));

    const nodes = rows.map((r) => {
      const u = byId.get(r.descendantId);
      return {
        userId: r.descendantId,
        depth: r.depth,
        email: u?.email ?? null,
        fullName: u?.fullName ?? null,
        mlmRank: u?.mlmRank ?? null,
        referrerId: u?.referrerId ?? null,
      };
    });

    return {
      rootUserId,
      maxDepth,
      truncated: total > nodes.length,
      totalDownline: total,
      nodes,
    };
  }
}
