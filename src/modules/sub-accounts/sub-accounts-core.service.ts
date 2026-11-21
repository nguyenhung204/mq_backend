import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  EmailAlreadyInUseException,
  SubAccountDeclinedRecentlyException,
  SubAccountDepthLimitException,
  SubAccountInviteInvalidException,
  SubAccountLimitException,
  SubAccountNotPendingException,
  SubAccountParentInvalidException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { RedisService } from '../../infra/redis/redis.service';
import { MLM_TREE_LOCK_KEY, MlmClosureService } from '../mlm/mlm-closure.service';
import { RegionsService } from '../regions/regions.service';
import { SettingsService } from '../settings/settings.service';
import { User } from '../users/entities/user.entity';
import { claimSubAccountSlot, releaseSubAccountSlot } from '../users/sub-account-counter';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';

/** After a decline the same owner cannot reserve the same e-mail again for this long (no instant re-creation + mail). */
export const SUB_ACCOUNT_DECLINE_COOLDOWN_HOURS = 168;
const declineKey = (ownerId: string, email: string) =>
  `subacc:declined:${ownerId}:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32)}`;

export type DiscardReason =
  | 'DECLINED'
  | 'EXPIRED'
  | 'REPLACED_BY_REGISTRATION'
  | 'WITHDRAWN'
  | 'ADMIN_DISCARD';

export type SubAccountCreationPath = 'ADMIN' | 'OWNER' | 'INVITE';

/** Roles a parent must NOT hold: staff accounts own no sub-accounts (the customer roles are BUYER / SELLER). */
const STAFF_ROLES: ReadonlySet<string> = new Set([
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
  UserRole.WAREHOUSE,
  UserRole.CS,
  UserRole.ACCOUNTANT,
]);

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface CreateSubAccountCore {
  email: string;
  passwordHash: string;
  fullName?: string | null;
  /** Optional region (D-C4-8: never inherited; default TW). */
  regionCode?: string;
}

interface Prepared {
  region: string | undefined;
  cap: number;
  maxDepth: number;
}

export interface CreatedSubAccount {
  user: User;
  parentId: string;
  depth: number;
  inviteId: string | null;
}

/**
 * C4: the single door that creates a sub-account (admin, owner and invite all end here), in ONE transaction:
 *   shared tree lock -> [consume the invite] -> lock the parent row -> checks -> conditional counter +1 ->
 *   insert the user (referrer_id = parent_account_id) -> closure rows -> wallet.
 * Any failure (cap, depth, duplicate email, closure) rolls back the counter and the invite with it.
 */
@Injectable()
export class SubAccountsCoreService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: SettingsService,
    private readonly closure: MlmClosureService,
    private readonly wallet: WalletLedgerService,
    private readonly regions: RegionsService,
    private readonly audit: AuditLogger,
    private readonly events: EventEmitter2,
    private readonly redis: RedisService,
  ) {}

  /** Admin / owner path: the parent is known. */
  async createUnder(
    parentId: string,
    input: CreateSubAccountCore,
    path: Exclude<SubAccountCreationPath, 'INVITE'>,
    actor: { id: string; email?: string | null },
    reason?: string,
  ): Promise<CreatedSubAccount> {
    const pre = await this.prepare(input.regionCode);
    // an OWNER names an e-mail he may not control: the account waits (PENDING_ACTIVATION) until the mailbox holder
    // claims it. Staff (reason required, audited) and invite registrations (the OTP already proved the mailbox) are ACTIVE.
    const status = path === 'OWNER' ? UserStatus.PENDING_ACTIVATION : UserStatus.ACTIVE;
    const created = await this.run((m) =>
      this.insertUnder(m, parentId, input, pre, null, status),
    );
    this.auditCreate(created, path, actor, reason);
    return created;
  }

  /**
   * The cheap refusals, read BEFORE the expensive password hash and before any write: owner state, the cap, a taken e-mail.
   * Racy by design (the transaction repeats every check under the lock); it only spares argon2 work on doomed requests.
   */
  async precheck(parentId: string, email: string): Promise<void> {
    const cap = await this.settings.get<number>('maxSubAccountsPerAccount');
    const [p] = (await this.dataSource.query(
      `SELECT status, roles, sub_account_count FROM users WHERE id = $1`,
      [parentId],
    )) as Array<{ status: UserStatus; roles: string; sub_account_count: number }>;
    if (!p || p.status === UserStatus.DELETED) throw new UserNotFoundException();
    if (p.status !== UserStatus.ACTIVE) throw new SubAccountParentInvalidException('parent_not_active');
    if (p.roles.split(',').some((r) => STAFF_ROLES.has(r))) throw new SubAccountParentInvalidException('staff_account');
    if (p.sub_account_count >= cap) throw new SubAccountLimitException({ cap });
    const taken: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM users WHERE email = $1 LIMIT 1`,
      [email.trim().toLowerCase()],
    );
    if (taken.length > 0) throw new EmailAlreadyInUseException();
  }

  /** The unclaimed sub-account of an e-mail, if any. */
  async findPendingByEmail(email: string): Promise<{ id: string; parentId: string } | null> {
    const rows: Array<{ id: string; parent_account_id: string }> = await this.dataSource.query(
      `SELECT id, parent_account_id FROM users WHERE email = $1 AND status = 'PENDING_ACTIVATION'`,
      [email.trim().toLowerCase()],
    );
    return rows[0] ? { id: rows[0].id, parentId: rows[0].parent_account_id } : null;
  }

  /** How the claim mail names the owner: his name, else his e-mail with the local part masked (a stranger reads it). */
  async ownerLabel(ownerId: string): Promise<string> {
    const [o] = (await this.dataSource.query(`SELECT full_name, email FROM users WHERE id = $1`, [ownerId])) as Array<{
      full_name: string | null;
      email: string;
    }>;
    if (!o) return 'Someone';
    if (o.full_name?.trim()) return o.full_name.trim();
    const [local, domain] = o.email.split('@');
    return `${local.slice(0, 1)}***@${domain ?? ''}`;
  }

  /**
   * The mailbox holder proved control with the e-mailed code and chose a password: PENDING_ACTIVATION -> ACTIVE.
   * One conditional UPDATE, so of a claim, an expiry and a delete racing on the row exactly one wins; the owner's counter
   * is untouched (the slot was held all along). The owner must still be ACTIVE (a suspended owner's reservations cannot be
   * claimed; they expire normally). Returns the active user, or null when it could not be claimed.
   */
  async claimPending(userId: string, passwordHash: string, fullName?: string | null): Promise<User | null> {
    const [rows] = (await this.dataSource.query(
      `UPDATE users SET password_hash = $2, status = 'ACTIVE', full_name = COALESCE($3, full_name)
        WHERE id = $1 AND status = 'PENDING_ACTIVATION'
          AND EXISTS (SELECT 1 FROM users p WHERE p.id = users.parent_account_id AND p.status = 'ACTIVE')
        RETURNING id, parent_account_id`,
      [userId, passwordHash, fullName?.trim() || null],
    )) as [Array<{ id: string; parent_account_id: string }>, number];
    if (rows.length === 0) return null;
    const user = await this.dataSource.getRepository(User).findOneByOrFail({ id: userId });
    this.audit.info({
      action: 'user.sub_account.claim',
      outcome: 'success',
      actorId: userId,
      actorEmail: user.email,
      resourceType: 'user',
      resourceId: userId,
      meta: { parentAccountId: rows[0].parent_account_id, via: 'RESET_OTP' },
    });
    return user;
  }

  /**
   * Gives an UNCLAIMED sub-account up (declined by the holder, 7 days passed, withdrawn by the owner, discarded by an admin).
   * One transaction under the row lock: the status must still be PENDING_ACTIVATION (a claim that won the race wins), the
   * e-mail is anonymised (frees it), the owner's slot comes back. Returns false when the row was no longer pending.
   */
  async discardPending(
    userId: string,
    reason: DiscardReason,
    actor?: { id: string; email?: string | null },
    note?: string,
  ): Promise<boolean> {
    const r = await this.dataSource.transaction((m) => this.discardInTx(m, userId, reason));
    if (!r) return false;
    await this.afterDiscard(userId, r.parentId, r.email, reason, actor, note);
    return true;
  }

  /** The owner withdraws one of HIS OWN unclaimed sub-accounts (e.g. a mistyped e-mail). Anything else of his is 404. */
  async withdrawPending(ownerId: string, userId: string, actor: { id: string; email?: string | null }): Promise<void> {
    const outcome = await this.dataSource.transaction(async (m) => {
      const [row] = (await m.query(
        `SELECT status, parent_account_id FROM users WHERE id = $1 FOR NO KEY UPDATE`,
        [userId],
      )) as Array<{ status: UserStatus; parent_account_id: string | null }>;
      // somebody else's account, an unknown id and a non-sub-account are all the same 404 (no existence oracle)
      if (!row || row.parent_account_id !== ownerId || row.status === UserStatus.DELETED) return 'NOT_FOUND' as const;
      if (row.status !== UserStatus.PENDING_ACTIVATION) return 'NOT_PENDING' as const;
      return (await this.discardInTx(m, userId, 'WITHDRAWN')) ?? ('NOT_PENDING' as const);
    });
    if (outcome === 'NOT_FOUND') throw new UserNotFoundException();
    if (outcome === 'NOT_PENDING') throw new SubAccountNotPendingException();
    await this.afterDiscard(userId, ownerId, outcome.email, 'WITHDRAWN', actor);
  }

  /**
   * A registration (or invite registration) for an e-mail that holds an unclaimed reservation: the reservation is discarded in the
   * SAME transaction as the new account, so a registration that fails (bad referrer, disabled region, e-mail race) leaves the
   * reservation exactly as it was. `work` creates the account on the manager it is given.
   */
  async createDiscardingReservation<T>(
    email: string,
    work: (m: EntityManager) => Promise<T>,
  ): Promise<T> {
    let discarded: { id: string; parentId: string; email: string } | null = null;
    const out = await this.dataSource.transaction(async (m) => {
      discarded = await this.discardReservedEmailInTx(m, email);
      return work(m);
    });
    if (discarded) {
      const d = discarded as { id: string; parentId: string; email: string };
      await this.afterDiscard(d.id, d.parentId, d.email, 'REPLACED_BY_REGISTRATION');
    }
    return out;
  }

  private async discardReservedEmailInTx(
    m: EntityManager,
    email: string,
  ): Promise<{ id: string; parentId: string; email: string } | null> {
    const [row] = (await m.query(
      `SELECT id FROM users WHERE email = $1 AND status = 'PENDING_ACTIVATION'`,
      [email.trim().toLowerCase()],
    )) as Array<{ id: string }>;
    if (!row) return null;
    const r = await this.discardInTx(m, row.id, 'REPLACED_BY_REGISTRATION');
    return r ? { id: row.id, parentId: r.parentId, email: r.email } : null;
  }

  /** Inside a transaction: the row lock, the status check, the anonymised e-mail, the slot back. */
  private async discardInTx(
    m: EntityManager,
    userId: string,
    _reason: DiscardReason,
  ): Promise<{ parentId: string; email: string } | null> {
    const [row] = (await m.query(
      `SELECT status, parent_account_id, email FROM users WHERE id = $1 FOR NO KEY UPDATE`,
      [userId],
    )) as Array<{ status: UserStatus; parent_account_id: string | null; email: string }>;
    if (!row || row.status !== UserStatus.PENDING_ACTIVATION) return null;
    await m.query(
      `UPDATE users SET email = $2, status = 'DELETED' WHERE id = $1 AND status = 'PENDING_ACTIVATION'`,
      [userId, `deleted_${userId}@anon.local`],
    );
    if (row.parent_account_id) await releaseSubAccountSlot(m, row.parent_account_id);
    return { parentId: row.parent_account_id ?? '', email: row.email };
  }

  private async afterDiscard(
    userId: string,
    parentId: string,
    email: string,
    reason: DiscardReason,
    actor?: { id: string; email?: string | null },
    note?: string,
  ): Promise<void> {
    this.audit.info({
      action: reason === 'ADMIN_DISCARD' ? 'admin.user.sub_account.discard' : 'user.sub_account.discard',
      outcome: 'success',
      actorId: actor?.id ?? null,
      actorEmail: actor?.email ?? undefined,
      resourceType: 'user',
      resourceId: userId,
      ...(note ? { reason: note } : {}),
      meta: { parentAccountId: parentId, reason, subAccountSlotReleased: true },
    });
    // the closure / referrer clean-up of every deleted user (under the tree lock); awaited: a sweep that discards many rows
    // must not start hundreds of listener transactions at once
    // FIRST the closure / referrer clean-up and the claim-code drop (`email` lets the OTP service drop the code that was mailed for the
    // discarded reservation): they must not depend on anything that can fail after the commit
    // best effort for the CALLER: the discard is committed; a failing listener must neither skip the cooldown below nor turn the
    // committed discard into a 500. It is reported (the consistency check and the next sweep see what a listener missed).
    try {
      await this.events.emitAsync('user.deleted', { userId, email, actorId: actor?.id ?? null });
    } catch (err) {
      this.audit.warn({
        action: 'user.sub_account.discard_listener_failed',
        outcome: 'failure',
        resourceType: 'user',
        resourceId: userId,
        reason: err instanceof Error ? err.message : String(err),
        meta: { parentAccountId: parentId, reason },
      });
    }
    // owner-side outcomes (declined, withdrawn, discarded by an admin) keep THIS owner from reserving the same address again at once.
    // Best effort: a Redis failure here must not turn a committed discard into an error (the cooldown is a convenience, not a rule of money)
    if (reason === 'DECLINED' || reason === 'WITHDRAWN' || reason === 'ADMIN_DISCARD') {
      try {
        await this.markDeclined(parentId, email);
      } catch (err) {
        this.audit.warn({
          action: 'user.sub_account.cooldown_failed',
          outcome: 'failure',
          resourceType: 'user',
          resourceId: userId,
          reason: err instanceof Error ? err.message : String(err),
          meta: { parentAccountId: parentId },
        });
      }
    }
  }

  /** Redis marker: the person at this e-mail declined THIS owner's reservation (blocks an instant re-creation + mail). */
  async markDeclined(ownerId: string, email: string): Promise<void> {
    await this.redis.set(declineKey(ownerId, email), '1', SUB_ACCOUNT_DECLINE_COOLDOWN_HOURS * 3600);
  }

  async assertNotRecentlyDeclined(ownerId: string, email: string): Promise<void> {
    if (await this.redis.get(declineKey(ownerId, email))) {
      throw new SubAccountDeclinedRecentlyException({ retryAfterHours: SUB_ACCOUNT_DECLINE_COOLDOWN_HOURS });
    }
  }

  /** Invite path: a valid token decides the parent; a registration that fails leaves the token usable. */
  async createFromInvite(
    tokenHash: string,
    input: CreateSubAccountCore,
  ): Promise<CreatedSubAccount> {
    const pre = await this.prepare(input.regionCode);
    let discarded: { id: string; parentId: string; email: string } | null = null;
    const created = await this.run(async (m) => {
      // the token is consumed by a conditional UPDATE: of two concurrent uses one waits for the other and then finds no PENDING row
      const [rows] = (await m.query(
        `UPDATE sub_account_invites SET status = 'USED', used_at = now()
          WHERE token_hash = $1 AND status = 'PENDING' AND expires_at > now()
          RETURNING id, parent_id`,
        [tokenHash],
      )) as [Array<{ id: string; parent_id: string }>, number];
      const invite = rows[0];
      if (!invite) throw new SubAccountInviteInvalidException();
      // an e-mail that ANOTHER owner has reserved (unclaimed) does not block this registration: the OTP just proved the mailbox,
      // so that reservation is discarded in this same transaction (a failure below keeps it)
      discarded = await this.discardReservedEmailInTx(m, input.email);
      const out = await this.insertUnder(m, invite.parent_id, input, pre, invite.id);
      await m.query(
        `UPDATE sub_account_invites SET used_by_user_id = $2 WHERE id = $1`,
        [invite.id, out.user.id],
      );
      return out;
    });
    this.auditCreate(created, 'INVITE', { id: created.user.id, email: created.user.email });
    if (discarded) {
      const d = discarded as { id: string; parentId: string; email: string };
      await this.afterDiscard(d.id, d.parentId, d.email, 'REPLACED_BY_REGISTRATION');
    }
    return created;
  }

  /** Validates an invite token without using it (register start): same single error for every bad state. */
  async assertInviteUsable(tokenHash: string): Promise<void> {
    const rows: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM sub_account_invites i JOIN users p ON p.id = i.parent_id
        WHERE i.token_hash = $1 AND i.status = 'PENDING' AND i.expires_at > now() AND p.status = 'ACTIVE'`,
      [tokenHash],
    );
    if (rows.length === 0) throw new SubAccountInviteInvalidException();
  }

  private async run(
    work: (m: EntityManager) => Promise<CreatedSubAccount>,
  ): Promise<CreatedSubAccount> {
    try {
      return await this.dataSource.transaction(async (m) => {
        await this.lockTreeShared(m);
        return work(m);
      });
    } catch (err) {
      if (isUniqueViolation(err, 'email')) throw new EmailAlreadyInUseException();
      throw err;
    }
  }

  private async lockTreeShared(m: EntityManager): Promise<void> {
    // idempotent inside one transaction (taking the same shared lock twice is fine)
    await m.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [MLM_TREE_LOCK_KEY]);
  }

  /**
   * Everything that needs a pooled connection of its own is read BEFORE the transaction opens: a transaction that holds a
   * connection while waiting for the parent lock must never need a second one, or a burst of creations exhausts the pool
   * with waiters and the lock holder can no longer finish.
   */
  private async prepare(regionCode: string | undefined): Promise<Prepared> {
    const region =
      regionCode === undefined ? undefined : (await this.regions.assertEnabled(regionCode)).code;
    return {
      region,
      cap: await this.settings.get<number>('maxSubAccountsPerAccount'),
      maxDepth: await this.settings.get<number>('maxSubAccountDepth'),
    };
  }

  private async insertUnder(
    m: EntityManager,
    parentId: string,
    input: CreateSubAccountCore,
    { region, cap, maxDepth }: Prepared,
    inviteId: string | null,
    status: UserStatus = UserStatus.ACTIVE,
  ): Promise<CreatedSubAccount> {
    // the parent row lock serialises every creation / deletion under this parent (NO KEY: FK checks of other rows still pass)
    const parents: Array<{
      id: string;
      status: UserStatus;
      roles: string;
      root_account_id: string | null;
    }> = await m.query(
      `SELECT id, status, roles, root_account_id FROM users WHERE id = $1 FOR NO KEY UPDATE`,
      [parentId],
    );
    const parent = parents[0];
    if (!parent || parent.status === UserStatus.DELETED) throw new UserNotFoundException();
    if (parent.status !== UserStatus.ACTIVE) {
      throw new SubAccountParentInvalidException('parent_not_active');
    }
    const roles = parent.roles.split(',').filter(Boolean);
    if (roles.some((r) => STAFF_ROLES.has(r))) {
      throw new SubAccountParentInvalidException('staff_account');
    }

    // depth of the new account = number of owners above it (the chain is immutable, so this cannot move under us)
    const [{ ancestors }] = (await m.query(
      `WITH RECURSIVE chain AS (
         SELECT id, parent_account_id, 0 AS d FROM users WHERE id = $1
         UNION ALL
         SELECT u.id, u.parent_account_id, c.d + 1 FROM users u JOIN chain c ON u.id = c.parent_account_id
       ) SELECT MAX(d)::int AS ancestors FROM chain`,
      [parentId],
    )) as Array<{ ancestors: number }>;
    const depth = ancestors + 1;
    if (depth > maxDepth) throw new SubAccountDepthLimitException({ maxDepth });

    if (!(await claimSubAccountSlot(m, parentId, cap))) {
      throw new SubAccountLimitException({ cap });
    }

    const user = await m.getRepository(User).save(
      m.getRepository(User).create({
        email: input.email.trim().toLowerCase(),
        passwordHash: input.passwordHash,
        fullName: input.fullName?.trim() || null,
        avatarUrl: null,
        status,
        roles: [UserRole.BUYER],
        shopId: null,
        referrerId: parentId,
        referralCode: null,
        mlmRank: 0,
        consecutiveQualifyingMonths: 0,
        parentAccountId: parentId,
        rootAccountId: parent.root_account_id ?? parent.id,
        ...(region ? { regionCode: region } : {}),
      }),
    );
    await this.wallet.ensureWallet(user.id, m);
    await this.closure.syncOnRegister(user.id, parentId, m);
    return { user, parentId, depth, inviteId };
  }

  private auditCreate(
    c: CreatedSubAccount,
    path: SubAccountCreationPath,
    actor: { id: string; email?: string | null },
    reason?: string,
  ): void {
    this.audit.info({
      action: path === 'ADMIN' ? 'admin.user.sub_account.create' : 'user.sub_account.create',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email ?? undefined,
      resourceType: 'user',
      resourceId: c.user.id,
      ...(reason ? { reason } : {}),
      meta: {
        parentAccountId: c.parentId,
        rootAccountId: c.user.rootAccountId,
        path,
        depth: c.depth,
        regionCode: c.user.regionCode,
        status: c.user.status,
        ...(c.inviteId ? { inviteId: c.inviteId } : {}),
      },
    });
  }
}

/** Postgres 23505 on the given column (the detail reads `Key (email)=(...) already exists.`). */
function isUniqueViolation(err: unknown, column: string): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: string; driverError?: { code?: string; detail?: string }; detail?: string };
  const code = e.code ?? e.driverError?.code;
  const detail = e.detail ?? e.driverError?.detail ?? '';
  return code === '23505' && detail.includes(`(${column})`);
}
