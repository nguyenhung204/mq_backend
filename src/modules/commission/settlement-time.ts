/**
 * Commission settlement calendar — customer-signed TIME-001 as GMT+8.
 * IANA zone Asia/Taipei (no DST) matches GMT+8 year-round for TW/VN ops.
 */
import { TW_CLOCK } from '../regions/region-clock';

export const SETTLEMENT_TIMEZONE = 'GMT+8' as const;
export const SETTLEMENT_IANA_TZ = 'Asia/Taipei' as const;
export const SETTLEMENT_UTC_OFFSET_HOURS = 8;
// C3a: the calendar maths lives in RegionClock; this file is the TW view of it (same signatures, same results).
const CLOCK = TW_CLOCK;

/** Wall-clock Y/M/D in the settlement timezone. */
export function wallClockSettlement(d = new Date()): {
  y: number;
  m: number;
  day: number;
} {
  return CLOCK.wallClock(d);
}

/** Previous calendar month in settlement TZ as `yyyy-mm`. */
export function previousYearMonthSettlement(d = new Date()): string {
  const { y, m } = wallClockSettlement(d);
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  return `${prev.y}-${String(prev.m).padStart(2, '0')}`;
}

/**
 * Half-open period [start, end) for a settlement calendar month.
 * e.g. 2026-06 → [2026-05-31T16:00:00.000Z, 2026-06-30T16:00:00.000Z)
 */
export function monthRangeSettlement(yearMonth: string): {
  start: Date;
  end: Date;
} {
  return CLOCK.monthRange(yearMonth);
}

/** Newest-first list of settlement year-months ending at current settlement month. */
export function listYearMonthsSettlement(monthsBack: number, now = new Date()): string[] {
  let { y, m } = wallClockSettlement(now);
  const out: string[] = [];
  for (let i = 0; i < monthsBack; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

/** Mid-month sample instant in settlement TZ (for seeds). */
export function midPreviousMonthSettlement(now = new Date()): Date {
  const ym = previousYearMonthSettlement(now);
  const [y, m] = ym.split('-').map(Number);
  // 15th 12:00 local GMT+8
  return CLOCK.localToInstant(y, m, 15, 12);
}

const QUARTER_PERIOD_RE = /^(\d{4})Q([1-4])$/;

export function isQuarterPeriodKey(periodKey: string): boolean {
  return QUARTER_PERIOD_RE.test(periodKey);
}

export function formatQuarterPeriodKey(year: number, quarter: number): string {
  if (quarter < 1 || quarter > 4) {
    throw new Error(`Invalid quarter: ${quarter}`);
  }
  return `${year}Q${quarter}`;
}

export function parseQuarterPeriodKey(periodKey: string): {
  year: number;
  quarter: number;
} {
  const m = QUARTER_PERIOD_RE.exec(periodKey);
  if (!m) {
    throw new Error(`Invalid quarter periodKey: ${periodKey}`);
  }
  return { year: Number(m[1]), quarter: Number(m[2]) };
}

export function periodKeyFromYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) {
    throw new Error(`Invalid yearMonth: ${yearMonth}`);
  }
  return formatQuarterPeriodKey(y, Math.ceil(m / 3));
}

/** Quarter containing `d` in settlement TZ. */
export function periodKeyForInstant(d = new Date()): string {
  const { y, m } = wallClockSettlement(d);
  return formatQuarterPeriodKey(y, Math.ceil(m / 3));
}

/** Previous calendar quarter in settlement TZ as `yyyyQn`. */
export function previousQuarterPeriodKey(d = new Date()): string {
  const { y, m } = wallClockSettlement(d);
  const q = Math.ceil(m / 3);
  if (q === 1) return formatQuarterPeriodKey(y - 1, 4);
  return formatQuarterPeriodKey(y, q - 1);
}

/**
 * True when the settlement quarter has fully closed (now >= quarter end).
 * Admin / cron should only settle closed quarters so GMV is not underpaid.
 */
export function isQuarterClosedSettlement(
  periodKey: string,
  now = new Date(),
): boolean {
  return now.getTime() >= quarterRangeSettlement(periodKey).end.getTime();
}

/**
 * Half-open [start, end) for a settlement calendar quarter.
 * e.g. 2026Q2 → [2026-03-31T16:00:00.000Z, 2026-06-30T16:00:00.000Z)
 */
export function quarterRangeSettlement(periodKey: string): {
  start: Date;
  end: Date;
} {
  parseQuarterPeriodKey(periodKey); // same error text as before for a malformed key
  return CLOCK.quarterRange(periodKey);
}

/** Last instant of the quarter (cutoff for rank freeze). */
export function quarterCutoffAt(periodKey: string): Date {
  return new Date(quarterRangeSettlement(periodKey).end.getTime() - 1);
}

/** First calendar day of the next quarter in settlement TZ (FX lock date). */
export function fxLockDateSettlement(periodKey: string): Date {
  return quarterRangeSettlement(periodKey).end;
}

export function monthsInQuarter(periodKey: string): string[] {
  const { year, quarter } = parseQuarterPeriodKey(periodKey);
  const startMonth = (quarter - 1) * 3 + 1;
  return [0, 1, 2].map(
    (i) => `${year}-${String(startMonth + i).padStart(2, '0')}`,
  );
}

export function listQuarterPeriodKeysSettlement(
  quartersBack: number,
  now = new Date(),
): string[] {
  const limit = Math.min(Math.max(quartersBack, 1), 16);
  const wall = wallClockSettlement(now);
  let y = wall.y;
  let q = Math.ceil(wall.m / 3);
  const out: string[] = [];
  for (let i = 0; i < limit; i++) {
    out.push(formatQuarterPeriodKey(y, q));
    q -= 1;
    if (q < 1) {
      q = 4;
      y -= 1;
    }
  }
  return out;
}

export function isWeekendSettlement(d: Date): boolean {
  const { y, m, day } = wallClockSettlement(d);
  const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Previous settlement-TZ calendar day at local 00:00. */
export function previousCalendarDaySettlement(d: Date): Date {
  return CLOCK.previousDayStart(d);
}

export function endOfSettlementDay(d: Date): Date {
  return CLOCK.endOfDay(d);
}
