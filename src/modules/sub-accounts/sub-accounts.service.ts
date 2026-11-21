import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import {
  SubAccountInviteLimitException,
  SubAccountNotPendingException,
  SubAccountInviteNotFoundException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, getSkipTake, toPaginatedData } from '../../common/pagination';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthService } from '../auth/auth.service';
import { PasswordService } from '../auth/password.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { SettingsService } from '../settings/settings.service';
import {
  CreateSubAccountDto,
  AdminCreateSubAccountDto,
} from './dto/sub-account.dto';
import { SubAccountBudgetService } from './sub-account-budget.service';
import { hashInviteToken, SubAccountsCoreService } from './sub-accounts-core.service';

/** An invite lives 7 days (D-C4-7). */
export const SUB_ACCOUNT_INVITE_TTL_DAYS = 7;
/** Open (pending, not expired) invites one account may hold: bounds the table, an invite does not reserve a slot. */
export const MAX_OPEN_INVITES_PER_ACCOUNT = 100;
/** Hard bound on the nested view: even with the 100-per-account cap the tree can be large. */
const TREE_ROW_HARD_CAP = 1000;

interface ChildRow {
  id: string;
  email: string;
  full_name: string | null;
  status: string;
  region_code: string;
  sub_account_count: number;
  created_at: Date;
}

const toChild = (r: ChildRow) => ({
  id: r.id,
  email: r.email,
  fullName: r.full_name,
  status: r.status,
  regionCode: r.region_code,
  subAccountCount: r.sub_account_count,
  createdAt: r.created_at,
});

@Injectable()
export class SubAccountsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly core: SubAccountsCoreService,
    private readonly settings: SettingsService,
    private readonly passwords: PasswordService,
    private readonly auth: AuthService,
    private readonly audit: AuditLogger,
    private readonly budget: SubAccountBudgetService,
  ) {}

  /** Owner (BUYER / SELLER, SELF) creates a sub-account under his own account. */
  async createByOwner(actor: AuthUser, dto: CreateSubAccountDto) {
    const created = await this.createUnder(actor.id, dto, 'OWNER', actor);
    return this.created(created.user.id, created);
  }

  /** ADMIN / SUPER_ADMIN create a sub-account under ANY account; the reason is mandatory and audited. */
  async createByAdmin(actor: AuthUser, parentId: string, dto: AdminCreateSubAccountDto) {
    const created = await this.createUnder(parentId, dto, 'ADMIN', actor, dto.reason);
    return this.created(created.user.id, created);
  }

  /**
   * Order: per-actor budget -> the cheap refusals (owner state, cap, taken e-mail) -> only then the password hash (argon2) ->
   * the one creation transaction. No password is chosen, returned or logged: the row gets an unguessable random password hash
   * that nobody sees. For an OWNER-created account (PENDING_ACTIVATION) the person at that e-mail receives a code through the
   * existing forgot-password flow, proves control with it and picks a password (or declines); the owner never sees the code.
   * An admin-created account is ACTIVE at once (reason audited) and the same mail lets the person set a password.
   * A mail failure does not undo the creation: the person can request a code at any time.
   */
  private async createUnder(
    parentId: string,
    dto: CreateSubAccountDto,
    path: 'OWNER' | 'ADMIN',
    actor: AuthUser,
    reason?: string,
  ) {
    await this.budget.consume(actor.id);
    await this.core.precheck(parentId, dto.email);
    // the person at that e-mail declined this owner a short while ago: no instant re-creation (and re-mail)
    if (path === 'OWNER') await this.core.assertNotRecentlyDeclined(parentId, dto.email);
    const passwordHash = await this.passwords.hash(randomBytes(32).toString('hex'));
    const created = await this.core.createUnder(
      parentId,
      {
        email: dto.email,
        passwordHash,
        fullName: dto.fullName,
        regionCode: dto.regionCode,
      },
      path,
      { id: actor.id, email: actor.email },
      reason,
    );
    // true only when a code was REALLY mailed (the per-e-mail hourly cap can swallow it without any error)
    let setupMailSent = false;
    try {
      setupMailSent = await this.auth.sendResetOtp(created.user.email);
    } catch {
      setupMailSent = false;
    }
    return { ...created, setupMailSent };
  }

  private created(
    id: string,
    c: { user: { email: string; fullName: string | null; regionCode: string; rootAccountId: string | null; createdAt: Date; status: string }; parentId: string; depth: number; setupMailSent: boolean },
  ) {
    return {
      message:
        c.user.status === 'PENDING_ACTIVATION'
          ? 'Sub-account created and waiting: the person at that e-mail must confirm it with the code that was e-mailed to them (it expires after 7 days).'
          : 'Sub-account created. A code to set the password was emailed to it.',
      data: {
        id,
        email: c.user.email,
        fullName: c.user.fullName,
        regionCode: c.user.regionCode,
        status: c.user.status,
        parentAccountId: c.parentId,
        rootAccountId: c.user.rootAccountId,
        depth: c.depth,
        setupMailSent: c.setupMailSent,
        createdAt: c.user.createdAt,
      },
    };
  }

  /** The owner withdraws one of his own unclaimed sub-accounts (a mistyped e-mail): the slot comes back at once. */
  async withdraw(actor: AuthUser, id: string) {
    await this.core.withdrawPending(actor.id, id, { id: actor.id, email: actor.email });
    return { message: 'Sub-account withdrawn', data: { id, status: 'WITHDRAWN', subAccountSlotReleased: true } };
  }

  /** Staff discard an unclaimed sub-account (reason required, audited); a lock / unlock of such a row is refused instead. */
  async adminDiscard(actor: AuthUser, id: string, reason: string) {
    const done = await this.core.discardPending(id, 'ADMIN_DISCARD', { id: actor.id, email: actor.email }, reason);
    if (!done) {
      const [row] = (await this.dataSource.query(`SELECT status FROM users WHERE id = $1`, [id])) as Array<{ status: string }>;
      if (!row || row.status === 'DELETED') throw new UserNotFoundException();
      throw new SubAccountNotPendingException();
    }
    return { message: 'Unclaimed sub-account discarded', data: { id, status: 'DISCARDED', subAccountSlotReleased: true } };
  }

  /** The caller's own direct, live sub-accounts (no id parameter: nobody can read another account's list). */
  async listMine(actor: AuthUser, page: PaginationInput) {
    const { skip, take } = getSkipTake(page);
    const [counts] = (await this.dataSource.query(
      `SELECT sub_account_count FROM users WHERE id = $1`,
      [actor.id],
    )) as Array<{ sub_account_count: number }>;
    if (!counts) throw new UserNotFoundException();
    const rows: ChildRow[] = await this.dataSource.query(
      `SELECT id, email, full_name, status, region_code, sub_account_count, created_at
         FROM users
        WHERE parent_account_id = $1 AND status <> 'DELETED'
        ORDER BY created_at, id LIMIT $2 OFFSET $3`,
      [actor.id, take, skip],
    );
    const cap = await this.settings.get<number>('maxSubAccountsPerAccount');
    const [{ pending }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS pending FROM users WHERE parent_account_id = $1 AND status = 'PENDING_ACTIVATION'`,
      [actor.id],
    )) as Array<{ pending: number }>;
    const paged = toPaginatedData(rows.map(toChild), counts.sub_account_count, page);
    // `data` is the plain list and `meta` carries the counters: the global ResponseInterceptor flattens `{ items, meta }`
    // and would drop any other key, so the counters must live INSIDE meta to reach the client
    return {
      message: 'Sub-accounts retrieved successfully',
      data: paged.items,
      meta: { ...paged.meta, subAccountCount: counts.sub_account_count, cap, pendingCount: pending },
    };
  }

  /** Staff: the nested sub-accounts below an account, breadth first, bounded by depth and rows. */
  async tree(accountId: string, opts: { maxDepth: number; limit: number }) {
    const [account] = (await this.dataSource.query(
      `SELECT id, email, full_name, status, sub_account_count FROM users WHERE id = $1`,
      [accountId],
    )) as Array<{ id: string; email: string; full_name: string | null; status: string; sub_account_count: number }>;
    if (!account) throw new UserNotFoundException();
    const limit = Math.min(opts.limit, TREE_ROW_HARD_CAP);
    const rows: Array<ChildRow & { parent_account_id: string; depth: number }> =
      await this.dataSource.query(
        `WITH RECURSIVE t AS (
           SELECT id, parent_account_id, 1 AS depth FROM users
            WHERE parent_account_id = $1 AND status <> 'DELETED'
           UNION ALL
           SELECT u.id, u.parent_account_id, t.depth + 1 FROM users u JOIN t ON u.parent_account_id = t.id
            WHERE u.status <> 'DELETED' AND t.depth < $2
         )
         SELECT u.id, u.email, u.full_name, u.status, u.region_code, u.sub_account_count, u.created_at,
                t.parent_account_id, t.depth
           FROM t JOIN users u ON u.id = t.id
          ORDER BY t.depth, u.created_at, u.id LIMIT $3`,
        [accountId, opts.maxDepth, limit + 1],
      );
    const truncated = rows.length > limit;
    return {
      message: 'Sub-account tree retrieved successfully',
      data: {
        account: {
          id: account.id,
          email: account.email,
          fullName: account.full_name,
          status: account.status,
          subAccountCount: account.sub_account_count,
        },
        items: rows.slice(0, limit).map((r) => ({
          ...toChild(r),
          parentAccountId: r.parent_account_id,
          depth: r.depth,
        })),
        truncated,
        maxDepth: opts.maxDepth,
        limit,
      },
    };
  }

  /** Staff: where an account sits (its owner chain and its root). */
  async rootOf(accountId: string) {
    const [row] = (await this.dataSource.query(
      `WITH RECURSIVE chain AS (
         SELECT id, parent_account_id, 0 AS d FROM users WHERE id = $1
         UNION ALL
         SELECT u.id, u.parent_account_id, c.d + 1 FROM users u JOIN chain c ON u.id = c.parent_account_id
       )
       SELECT a.id, a.email, a.parent_account_id, COALESCE(a.root_account_id, a.id) AS root_id,
              r.email AS root_email, r.full_name AS root_full_name,
              (SELECT MAX(d) FROM chain)::int AS depth
         FROM users a JOIN users r ON r.id = COALESCE(a.root_account_id, a.id)
        WHERE a.id = $1`,
      [accountId],
    )) as Array<{
      id: string;
      email: string;
      parent_account_id: string | null;
      root_id: string;
      root_email: string;
      root_full_name: string | null;
      depth: number;
    }>;
    if (!row) throw new UserNotFoundException();
    return {
      message: 'Account root retrieved successfully',
      data: {
        id: row.id,
        email: row.email,
        parentAccountId: row.parent_account_id,
        rootAccountId: row.root_id,
        isSubAccount: row.parent_account_id !== null,
        depth: row.depth,
        root: { id: row.root_id, email: row.root_email, fullName: row.root_full_name },
      },
    };
  }

  // ------------------------------------------------------------------ invites

  /** One-time, expiring token under the caller's account. The token is returned HERE ONLY (only its hash is kept). */
  async createInvite(actor: AuthUser) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SUB_ACCOUNT_INVITE_TTL_DAYS * 24 * 3600 * 1000);
    const invite = await this.dataSource.transaction(async (m) => {
      // the owner row lock makes the open-invite bound exact
      const locked: unknown[] = await m.query(
        `SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE`,
        [actor.id],
      );
      if (locked.length === 0) throw new UserNotFoundException();
      const [{ open }] = (await m.query(
        `SELECT COUNT(*)::int AS open FROM sub_account_invites
          WHERE parent_id = $1 AND status = 'PENDING' AND expires_at > now()`,
        [actor.id],
      )) as Array<{ open: number }>;
      if (open >= MAX_OPEN_INVITES_PER_ACCOUNT) {
        throw new SubAccountInviteLimitException({ cap: MAX_OPEN_INVITES_PER_ACCOUNT });
      }
      const [row] = (await m.query(
        `INSERT INTO sub_account_invites (parent_id, token_hash, created_by, expires_at)
         VALUES ($1, $2, $1, $3) RETURNING id, created_at`,
        [actor.id, hashInviteToken(token), expiresAt],
      )) as Array<{ id: string; created_at: Date }>;
      return row;
    });
    this.audit.info({
      action: 'user.sub_account.invite.create',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'sub_account_invite',
      resourceId: invite.id,
      meta: { parentAccountId: actor.id, expiresAt: expiresAt.toISOString() },
    });
    return {
      message: 'Invite created. Share the token now: it is not shown again.',
      data: { id: invite.id, token, expiresAt, createdAt: invite.created_at },
    };
  }

  async listInvites(actor: AuthUser, page: PaginationInput) {
    const { skip, take } = getSkipTake(page);
    const [{ total }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS total FROM sub_account_invites WHERE parent_id = $1`,
      [actor.id],
    )) as Array<{ total: number }>;
    const rows: Array<{
      id: string;
      status: string;
      expires_at: Date;
      used_by_user_id: string | null;
      used_at: Date | null;
      revoked_at: Date | null;
      created_at: Date;
      expired: boolean;
    }> = await this.dataSource.query(
      `SELECT id, status, expires_at, used_by_user_id, used_at, revoked_at, created_at,
              (status = 'PENDING' AND expires_at <= now()) AS expired
         FROM sub_account_invites WHERE parent_id = $1
        ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
      [actor.id, take, skip],
    );
    return {
      message: 'Invites retrieved successfully',
      data: toPaginatedData(
        rows.map((r) => ({
          id: r.id,
          status: r.expired ? 'EXPIRED' : r.status,
          expiresAt: r.expires_at,
          usedByUserId: r.used_by_user_id,
          usedAt: r.used_at,
          revokedAt: r.revoked_at,
          createdAt: r.created_at,
        })),
        total,
        page,
      ),
    };
  }

  /** Revoke an own pending invite. Someone else's invite is a 404; an invite already used / revoked answers `changed: false`. */
  async revokeInvite(actor: AuthUser, inviteId: string) {
    const [rows] = (await this.dataSource.query(
      `UPDATE sub_account_invites SET status = 'REVOKED', revoked_at = now()
        WHERE id = $1 AND parent_id = $2 AND status = 'PENDING' RETURNING id`,
      [inviteId, actor.id],
    )) as [Array<{ id: string }>, number];
    if (rows.length > 0) {
      this.audit.info({
        action: 'user.sub_account.invite.revoke',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'sub_account_invite',
        resourceId: inviteId,
        meta: { parentAccountId: actor.id },
      });
      return { message: 'Invite revoked', data: { id: inviteId, status: 'REVOKED', changed: true } };
    }
    const [existing] = (await this.dataSource.query(
      `SELECT status FROM sub_account_invites WHERE id = $1 AND parent_id = $2`,
      [inviteId, actor.id],
    )) as Array<{ status: string }>;
    if (!existing) throw new SubAccountInviteNotFoundException();
    return {
      message: 'Invite was not pending',
      data: { id: inviteId, status: existing.status, changed: false },
    };
  }
}
