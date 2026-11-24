import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { isQuarterPeriodKey, quarterRangeSettlement } from '../commission/settlement-time';
import { SettingsService } from '../settings/settings.service';
import { DividendLockService } from './dividend-lock.service';
import { currentQuarter, quartersBetween } from './dividend-quarter';
import {
  capViolations,
  Holding,
  holdingsAt,
  SlotCaps,
  SlotEntryLite,
  totalSlots,
} from './dividend-slots';
import {
  dividendCapExceeded,
  dividendInsufficient,
  dividendInvalid,
  dividendQuarterLocked,
  dividendUserNotFound,
} from './dividend.errors';

export const MAX_SLOTS_PER_WRITE = 1_000_000;

interface EntryDbRow {
  id: string;
  seq: string;
  user_id: string;
  quarter: string;
  slots: number;
  expires_at: Date | null;
  kind: string;
  transfer_id: string | null;
  counterparty_user_id: string | null;
  reason: string;
  created_by: string;
  created_at: Date;
}

const ENTRY_COLUMNS = `id, seq::text AS seq, user_id, quarter, slots, expires_at, kind, transfer_id,
  counterparty_user_id, reason, created_by, created_at`;

export const toEntryLite = (r: EntryDbRow): SlotEntryLite => ({
  seq: Number(r.seq),
  userId: r.user_id,
  quarter: r.quarter,
  slots: r.slots,
  expiresAt: r.expires_at ? new Date(r.expires_at) : null,
});

export function entryView(r: EntryDbRow) {
  return {
    id: r.id,
    userId: r.user_id,
    quarter: r.quarter,
    slots: r.slots,
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    kind: r.kind,
    transferId: r.transfer_id,
    counterpartyUserId: r.counterparty_user_id,
    reason: r.reason,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export async function loadEntryLites(
  manager: EntityManager | DataSource,
  uptoQuarter?: string,
): Promise<SlotEntryLite[]> {
  const rows: EntryDbRow[] = uptoQuarter
    ? await manager.query(`SELECT ${ENTRY_COLUMNS} FROM dividend_slot_entries WHERE quarter <= $1`, [uptoQuarter])
    : await manager.query(`SELECT ${ENTRY_COLUMNS} FROM dividend_slot_entries`);
  return rows.map(toEntryLite);
}

@Injectable()
export class DividendSlotsService {
  /** Test seam. */
  now: () => Date = () => new Date();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: SettingsService,
    private readonly locks: DividendLockService,
    private readonly audit: AuditLogger,
  ) {}

  /** Admin sets the number of slots of one root account from `quarter` on (a new append-only version). */
  async setSlots(
    actor: AuthUser,
    input: { userId: string; slots: number; quarter?: string; expiresAt?: Date | null; reason: string },
  ) {
    const quarter = this.resolveQuarter(input.quarter);
    const { userId, slots, reason } = input;
    const expiresAt = input.expiresAt ?? null;
    if (!Number.isInteger(slots) || slots < 0 || slots > MAX_SLOTS_PER_WRITE) {
      throw dividendInvalid(`slots must be an integer between 0 and ${MAX_SLOTS_PER_WRITE}`, { field: 'slots' });
    }
    if (expiresAt) {
      if (Number.isNaN(expiresAt.getTime())) throw dividendInvalid('expiresAt is not a valid date', { field: 'expiresAt' });
      if (slots === 0) throw dividendInvalid('expiresAt makes no sense with 0 slots', { field: 'expiresAt' });
      if (expiresAt.getTime() <= quarterRangeSettlement(quarter).start.getTime()) {
        throw dividendInvalid('expiresAt must be after the start of the quarter the change applies from', {
          field: 'expiresAt',
        });
      }
      // The dividend uses the slots held at the END of the quarter: a holding that expires on or before that instant is worth 0
      // there, so it would never be paid (and it would slip past the per-account cap, which is checked on the same holdings).
      if (expiresAt.getTime() <= quarterRangeSettlement(quarter).end.getTime()) {
        throw dividendInvalid(
          'expiresAt must be after the end of the quarter the change applies from: slots that expire earlier count as 0 at quarter end and would never be paid',
          { field: 'expiresAt', quarterEnd: quarterRangeSettlement(quarter).end.toISOString() },
        );
      }
    }
    const caps = await this.caps();

    const out = await this.dataSource.transaction(async (manager) => {
      await this.lockSlots(manager);
      const now = this.now();
      await this.assertEditable(quarter, now, manager);
      await this.assertUsers(manager, [userId]);

      const entries = await loadEntryLites(manager);
      const before = holdingsAt(entries, quarter).get(userId);
      const beforeSlots = before?.slots ?? 0;
      const sameExpiry = (before?.expiresAt?.getTime() ?? null) === (expiresAt?.getTime() ?? null);
      if (beforeSlots === slots && (sameExpiry || slots === 0)) {
        throw dividendInvalid('No change: the account already has this number of slots from that quarter', {
          quarter,
          slots,
        });
      }

      const rows: EntryDbRow[] = await manager.query(
        `INSERT INTO dividend_slot_entries (user_id, quarter, slots, expires_at, kind, reason, created_by)
         VALUES ($1, $2, $3, $4, 'SET', $5, $6) RETURNING ${ENTRY_COLUMNS}`,
        [userId, quarter, slots, expiresAt, reason, actor.id],
      );
      this.assertCaps(entries, [toEntryLite(rows[0])], quarter, now, caps);
      return { row: rows[0], beforeSlots };
    });

    this.audit.info({
      action: 'admin.dividend.slots.set',
      outcome: 'success',
      resourceType: 'dividend_slots',
      resourceId: userId,
      reason,
      before: { slots: out.beforeSlots },
      after: { slots, quarter, expiresAt: expiresAt ? expiresAt.toISOString() : null },
    });
    return entryView(out.row);
  }

  /** Admin moves slots between two root accounts: two linked append-only legs in ONE transaction. */
  async transfer(
    actor: AuthUser,
    input: { fromUserId: string; toUserId: string; slots: number; quarter?: string; reason: string },
  ) {
    const quarter = this.resolveQuarter(input.quarter);
    const { fromUserId, toUserId, slots, reason } = input;
    if (!Number.isInteger(slots) || slots < 1 || slots > MAX_SLOTS_PER_WRITE) {
      throw dividendInvalid(`slots must be an integer between 1 and ${MAX_SLOTS_PER_WRITE}`, { field: 'slots' });
    }
    if (fromUserId === toUserId) throw dividendInvalid('Cannot transfer slots to the same account');
    const caps = await this.caps();

    const out = await this.dataSource.transaction(async (manager) => {
      await this.lockSlots(manager);
      const now = this.now();
      await this.assertEditable(quarter, now, manager);
      await this.assertUsers(manager, [fromUserId, toUserId]);

      const entries = await loadEntryLites(manager);
      // A leg written at quarter Q carries forward only until the account's next version.
      // If either account already has a later version, the two legs would no longer
      // cancel out in that later quarter (slots created or destroyed): refuse.
      const later = entries.filter(
        (e) => e.quarter > quarter && (e.userId === fromUserId || e.userId === toUserId),
      );
      if (later.length > 0) {
        throw dividendInvalid(
          'An account involved already has a later-quarter version; transfer at the latest quarter instead',
          { quarter, laterQuarters: [...new Set(later.map((e) => e.quarter))].sort() },
        );
      }
      const h = holdingsAt(entries, quarter);
      const from = h.get(fromUserId);
      const to = h.get(toUserId);
      if (!from || from.slots < slots) {
        throw dividendInsufficient('The source account does not hold enough slots at that quarter', {
          quarter,
          available: from?.slots ?? 0,
          requested: slots,
        });
      }
      // A holding has ONE expiry for all its slots. The moved slots keep the expiry of the source (null = none); the source keeps its
      // expiry for what is left. The receiver can only take them when that does not mix two expiries in one holding: it is empty
      // (it gets the moved slots' expiry) or its slots already expire at the very same moment. Otherwise the moved slots would silently
      // start expiring (or stop expiring) with the receiver's: refuse and say why.
      const toBase = to?.slots ?? 0;
      const toExpiry = toBase > 0 ? to!.expiresAt : null;
      const movedExpiry = from.expiresAt;
      if (toBase > 0 && (movedExpiry?.getTime() ?? null) !== (toExpiry?.getTime() ?? null)) {
        throw dividendInvalid(
          'The receiving account holds slots with a different expiry; one holding has one expiry, so slots with another expiry cannot be added to it',
          {
            field: 'toUserId',
            movedExpiresAt: movedExpiry ? movedExpiry.toISOString() : null,
            receiverExpiresAt: toExpiry ? toExpiry.toISOString() : null,
          },
        );
      }
      const outExpiry = from.slots - slots > 0 ? from.expiresAt : null;
      const transferId = randomUUID();
      const insert = (userId: string, newSlots: number, expires: Date | null, kind: string, counterparty: string) =>
        manager.query(
          `INSERT INTO dividend_slot_entries
             (user_id, quarter, slots, expires_at, kind, transfer_id, counterparty_user_id, reason, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${ENTRY_COLUMNS}`,
          [userId, quarter, newSlots, expires, kind, transferId, counterparty, reason, actor.id],
        ) as Promise<EntryDbRow[]>;
      const [outLeg] = await insert(fromUserId, from.slots - slots, outExpiry, 'TRANSFER_OUT', toUserId);
      const [inLeg] = await insert(toUserId, toBase + slots, movedExpiry, 'TRANSFER_IN', fromUserId);
      this.assertCaps(entries, [toEntryLite(outLeg), toEntryLite(inLeg)], quarter, now, caps);
      return { transferId, outLeg, inLeg, fromBefore: from.slots, toBefore: toBase };
    });

    this.audit.info({
      action: 'admin.dividend.slots.transfer',
      outcome: 'success',
      resourceType: 'dividend_slots',
      resourceId: out.transferId,
      reason,
      before: { [fromUserId]: out.fromBefore, [toUserId]: out.toBefore },
      after: { [fromUserId]: out.outLeg.slots, [toUserId]: out.inLeg.slots, quarter, transferred: slots },
    });
    return { transferId: out.transferId, legs: [entryView(out.outLeg), entryView(out.inLeg)] };
  }

  /** Holdings at the end of `quarter` (default: current quarter), with lock state and caps. */
  async holdings(quarterIn?: string) {
    const now = this.now();
    const quarter = quarterIn ?? currentQuarter(now);
    if (!isQuarterPeriodKey(quarter)) throw dividendInvalid('quarter must look like 2026Q4', { field: 'quarter' });
    const entries = await loadEntryLites(this.dataSource, quarter);
    const holdings = [...holdingsAt(entries, quarter).values()].filter((x) => x.slots > 0 || x.expiresAt);
    const users = await this.userInfo(holdings.map((x) => x.userId));
    const lock = await this.locks.state(quarter, now);
    return {
      quarter,
      locked: lock.locked,
      lockAt: lock.lockAt.toISOString(),
      editWindowDays: lock.editWindowDays,
      caps: await this.caps(),
      totalSlots: totalSlots(new Map(holdings.map((x) => [x.userId, x]))),
      items: holdings
        .sort((a, b) => b.slots - a.slots || a.userId.localeCompare(b.userId))
        .map((x: Holding) => ({
          userId: x.userId,
          email: users.get(x.userId)?.email ?? null,
          fullName: users.get(x.userId)?.fullName ?? null,
          slots: x.slots,
          expiresAt: x.expiresAt ? x.expiresAt.toISOString() : null,
          sinceQuarter: x.sinceQuarter,
        })),
    };
  }

  /** Append-only change log, newest first. */
  async history(opts: { userId?: string; limit?: number }) {
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 200);
    const rows: EntryDbRow[] = opts.userId
      ? await this.dataSource.query(
          `SELECT ${ENTRY_COLUMNS} FROM dividend_slot_entries WHERE user_id = $1 ORDER BY dividend_slot_entries.seq DESC LIMIT $2`,
          [opts.userId, take],
        )
      : await this.dataSource.query(
          `SELECT ${ENTRY_COLUMNS} FROM dividend_slot_entries ORDER BY dividend_slot_entries.seq DESC LIMIT $1`,
          [take],
        );
    return rows.map(entryView);
  }

  async userInfo(ids: string[]): Promise<Map<string, { email: string; fullName: string | null }>> {
    if (ids.length === 0) return new Map();
    const rows: Array<{ id: string; email: string; full_name: string | null }> = await this.dataSource.query(
      `SELECT id, email, full_name FROM users WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, { email: r.email, fullName: r.full_name }]));
  }

  private resolveQuarter(q?: string): string {
    const current = currentQuarter(this.now());
    const quarter = q ?? current;
    if (!isQuarterPeriodKey(quarter)) throw dividendInvalid('quarter must look like 2026Q4', { field: 'quarter' });
    if (quarter > current) {
      throw dividendInvalid('Slots cannot be edited for a future quarter', { field: 'quarter', current });
    }
    return quarter;
  }

  /** R8: a locked quarter rejects every edit. */
  private async assertEditable(quarter: string, now: Date, manager: EntityManager): Promise<void> {
    const lock = await this.locks.state(quarter, now, manager);
    if (lock.locked) throw dividendQuarterLocked(quarter, lock.lockAt);
  }

  private async lockSlots(manager: EntityManager): Promise<void> {
    // One global lock: admin volume is tiny, and it makes the maxTotalSlots check exact.
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['dividend_slots']);
  }

  private async assertUsers(manager: EntityManager, ids: string[]): Promise<void> {
    // C4: an account still waiting for its e-mail holder to claim it is not offered slots (treated as unknown)
    const rows: Array<{ id: string }> = await manager.query(
      `SELECT id FROM users WHERE id = ANY($1::uuid[]) AND status <> 'PENDING_ACTIVATION'`,
      [ids],
    );
    const found = new Set(rows.map((r) => r.id));
    for (const id of ids) if (!found.has(id)) throw dividendUserNotFound(id);
  }

  private async caps(): Promise<SlotCaps> {
    return {
      maxSlotsPerAccount: await this.settings.get<number | null>('maxSlotsPerAccount'),
      maxTotalSlots: await this.settings.get<number | null>('maxTotalSlots'),
    };
  }

  private assertCaps(
    before: SlotEntryLite[],
    added: SlotEntryLite[],
    quarter: string,
    now: Date,
    caps: SlotCaps,
  ): void {
    const quarters = quartersBetween(quarter, currentQuarter(now));
    const violations = capViolations(before, [...before, ...added], quarters, caps);
    if (violations.length > 0) throw dividendCapExceeded({ violations, caps });
  }
}
