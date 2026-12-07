import { quarterRangeSettlement } from '../commission/settlement-time';

/**
 * R2c: pure slot arithmetic over the append-only entries. No I/O.
 *
 * The slots of an account at quarter Q = the latest version (highest quarter
 * <= Q, then highest seq) - the number at the END of the quarter, never an
 * average. If that version has an `expiresAt` at or before the end of Q the
 * account counts 0 (the slots expired; an older version is NOT resurrected).
 */
export interface SlotEntryLite {
  seq: number;
  userId: string;
  quarter: string;
  slots: number;
  expiresAt: Date | null;
}

export interface Holding {
  userId: string;
  slots: number;
  /** as entered, before the expiry is applied */
  rawSlots: number;
  expiresAt: Date | null;
  /** quarter of the version that produced the number */
  sinceQuarter: string;
  /** seq of that version */
  entrySeq: number;
}

/** Holdings (including accounts that currently count 0) at the end of `quarter`. */
export function holdingsAt(entries: SlotEntryLite[], quarter: string): Map<string, Holding> {
  const end = quarterRangeSettlement(quarter).end.getTime();
  const latest = new Map<string, SlotEntryLite>();
  for (const e of entries) {
    if (e.quarter > quarter) continue;
    const cur = latest.get(e.userId);
    if (!cur || e.quarter > cur.quarter || (e.quarter === cur.quarter && e.seq > cur.seq)) {
      latest.set(e.userId, e);
    }
  }
  const out = new Map<string, Holding>();
  for (const [userId, e] of latest) {
    const expired = e.expiresAt != null && e.expiresAt.getTime() <= end;
    out.set(userId, {
      userId,
      slots: expired ? 0 : e.slots,
      rawSlots: e.slots,
      expiresAt: e.expiresAt,
      sinceQuarter: e.quarter,
      entrySeq: e.seq,
    });
  }
  return out;
}

export function totalSlots(h: Map<string, Holding>): number {
  let t = 0;
  for (const v of h.values()) t += v.slots;
  return t;
}

export interface SlotCaps {
  maxSlotsPerAccount: number | null;
  maxTotalSlots: number | null;
}

export interface CapViolation {
  quarter: string;
  kind: 'account' | 'total';
  userId?: string;
  value: number;
  cap: number;
}

/**
 * Caps bind NEW writes only: a quarter is flagged only where the write made an
 * account (or the total) larger than before AND above the cap. Lowering a
 * number is always allowed, even while an old state exceeds a newer cap.
 */
export function capViolations(
  before: SlotEntryLite[],
  after: SlotEntryLite[],
  quarters: string[],
  caps: SlotCaps,
): CapViolation[] {
  const out: CapViolation[] = [];
  for (const q of quarters) {
    const b = holdingsAt(before, q);
    const a = holdingsAt(after, q);
    if (caps.maxSlotsPerAccount != null) {
      for (const [userId, h] of a) {
        const was = b.get(userId)?.slots ?? 0;
        if (h.slots > caps.maxSlotsPerAccount && h.slots > was) {
          out.push({ quarter: q, kind: 'account', userId, value: h.slots, cap: caps.maxSlotsPerAccount });
        }
      }
    }
    if (caps.maxTotalSlots != null) {
      const ta = totalSlots(a);
      if (ta > caps.maxTotalSlots && ta > totalSlots(b)) {
        out.push({ quarter: q, kind: 'total', value: ta, cap: caps.maxTotalSlots });
      }
    }
  }
  return out;
}
