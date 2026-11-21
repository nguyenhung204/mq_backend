import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  EmailAlreadyInUseException,
  SubAccountDepthLimitException,
  SubAccountInviteInvalidException,
  SubAccountLimitException,
  SubAccountParentInvalidException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MLM_TREE_LOCK_KEY, MlmClosureService } from '../mlm/mlm-closure.service';
import { RegionsService } from '../regions/regions.service';
import { SettingsService } from '../settings/settings.service';
import { User } from '../users/entities/user.entity';
import { claimSubAccountSlot, releaseSubAccountSlot } from '../users/sub-account-counter';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';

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

  /**
   * The mailbox holder proved control (reset code or registration OTP) and chose a password: PENDING_ACTIVATION -> ACTIVE.
   * One conditional UPDATE, so of a claim, an expiry and a delete racing on the row exactly one wins; the owner's counter
   * is untouched (the slot was held all along). Returns the active user, or null when it was no longer pending.
   */
  async claimPending(
    userId: string,
    passwordHash: string,
    via: 'RESET_OTP' | 'REGISTRATION',
    fullName?: string | null,
  ): Promise<User | null> {
    const [rows] = (await this.dataSource.query(
      `UPDATE users SET password_hash = $2, status = 'ACTIVE', full_name = COALESCE($3, full_name)
        WHERE id = $1 AND status = 'PENDING_ACTIVATION'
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
      meta: { parentAccountId: rows[0].parent_account_id, via },
    });
    return user;
  }

  /**
   * Gives an UNCLAIMED sub-account up: the e-mail holder declined, the 7 days passed, or the same person registered
   * normally with another referrer. One transaction under the row lock: the status must still be PENDING_ACTIVATION
   * (a claim that won the race wins), the e-mail is anonymised (frees it), the owner's slot comes back. Returns false when
   * the row was no longer pending.
   */
  async discardPending(
    userId: string,
    reason: 'DECLINED' | 'EXPIRED' | 'REPLACED_BY_REGISTRATION',
  ): Promise<boolean> {
    const parentId = await this.dataSource.transaction(async (m) => {
      const [row] = (await m.query(
        `SELECT status, parent_account_id FROM users WHERE id = $1 FOR NO KEY UPDATE`,
        [userId],
      )) as Array<{ status: UserStatus; parent_account_id: string | null }>;
      if (!row || row.status !== UserStatus.PENDING_ACTIVATION) return null;
      await m.query(
        `UPDATE users SET email = $2, status = 'DELETED' WHERE id = $1 AND status = 'PENDING_ACTIVATION'`,
        [userId, `deleted_${userId}@anon.local`],
      );
      if (row.parent_account_id) await releaseSubAccountSlot(m, row.parent_account_id);
      return row.parent_account_id ?? '';
    });
    if (parentId === null) return false;
    this.audit.info({
      action: 'user.sub_account.discard',
      outcome: 'success',
      actorId: null,
      resourceType: 'user',
      resourceId: userId,
      meta: { parentAccountId: parentId, reason, subAccountSlotReleased: true },
    });
    // the closure / referrer clean-up of every deleted user (under the tree lock)
    this.events.emit('user.deleted', { userId, actorId: null });
    return true;
  }

  /** Invite path: a valid token decides the parent; a registration that fails leaves the token usable. */
  async createFromInvite(
    tokenHash: string,
    input: CreateSubAccountCore,
  ): Promise<CreatedSubAccount> {
    const pre = await this.prepare(input.regionCode);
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
      const out = await this.insertUnder(m, invite.parent_id, input, pre, invite.id);
      await m.query(
        `UPDATE sub_account_invites SET used_by_user_id = $2 WHERE id = $1`,
        [invite.id, out.user.id],
      );
      return out;
    });
    this.auditCreate(created, 'INVITE', { id: created.user.id, email: created.user.email });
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
