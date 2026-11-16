import { periodKeyForInstant, quarterRangeSettlement } from '../commission/settlement-time';

/**
 * R2c/R8: when does a dividend quarter lock? Quarter Q ends at `end`
 * (00:00 Asia/Taipei of day T+1, T = last day). With XX = the edit window in
 * days, the quarter locks at 00:01 of day T+XX+1 = end + XX days + 1 minute.
 *
 * A locked quarter must never reopen. XX is a setting that can be raised, so the
 * lock is evaluated against the history of XX: Q is locked when at some instant
 * s <= now the XX in force at s had already passed its lock time.
 */
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface WindowPeriod {
  /** null = since the beginning. */
  from: Date | null;
  /** null = still in force. */
  to: Date | null;
  days: number;
}

export interface WindowHistoryRow {
  oldValue: number | null;
  newValue: number | null;
  at: Date;
}

/** history in any order; a null stored value means "not configured" = 0 days. */
export function buildWindowPeriods(history: WindowHistoryRow[], currentDays: number): WindowPeriod[] {
  const asc = [...history].sort((a, b) => a.at.getTime() - b.at.getTime());
  if (asc.length === 0) return [{ from: null, to: null, days: currentDays }];
  const periods: WindowPeriod[] = [{ from: null, to: asc[0].at, days: asc[0].oldValue ?? 0 }];
  asc.forEach((row, i) => {
    periods.push({
      from: row.at,
      to: i + 1 < asc.length ? asc[i + 1].at : null,
      days: row.newValue ?? 0,
    });
  });
  return periods;
}

export function quarterLockAtFor(quarter: string, days: number): Date {
  return new Date(quarterRangeSettlement(quarter).end.getTime() + days * DAY_MS + MINUTE_MS);
}

export interface QuarterLockState {
  locked: boolean;
  /** When it locked (locked) or when it will lock under the XX in force now. */
  lockAt: Date;
}

export function quarterLockState(quarter: string, now: Date, periods: WindowPeriod[]): QuarterLockState {
  let lockedAt: Date | null = null;
  for (const p of periods) {
    const candidate = quarterLockAtFor(quarter, p.days);
    const s = p.from && p.from.getTime() > candidate.getTime() ? p.from : candidate;
    if (s.getTime() > now.getTime()) continue;
    if (p.to && s.getTime() >= p.to.getTime()) continue;
    if (!lockedAt || s.getTime() < lockedAt.getTime()) lockedAt = s;
  }
  if (lockedAt) return { locked: true, lockAt: lockedAt };
  return { locked: false, lockAt: quarterLockAtFor(quarter, periods[periods.length - 1].days) };
}

/** Quarter keys from `from` to `to` inclusive (YYYYQn, ascending). */
export function quartersBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let q = Number(from.slice(5));
  const endY = Number(to.slice(0, 4));
  const endQ = Number(to.slice(5));
  while (y < endY || (y === endY && q <= endQ)) {
    out.push(`${y}Q${q}`);
    q += 1;
    if (q > 4) {
      q = 1;
      y += 1;
    }
  }
  return out;
}

export function currentQuarter(now: Date): string {
  return periodKeyForInstant(now);
}
