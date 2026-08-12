/**
 * Commission settlement calendar — customer-signed TIME-001 as GMT+8.
 * IANA zone Asia/Taipei (no DST) matches GMT+8 year-round for TW/VN ops.
 */
export const SETTLEMENT_TIMEZONE = 'GMT+8' as const;
export const SETTLEMENT_IANA_TZ = 'Asia/Taipei' as const;
export const SETTLEMENT_UTC_OFFSET_HOURS = 8;
const OFFSET_MS = SETTLEMENT_UTC_OFFSET_HOURS * 60 * 60 * 1000;

/** Wall-clock Y/M/D in the settlement timezone. */
export function wallClockSettlement(d = new Date()): {
  y: number;
  m: number;
  day: number;
} {
  const shifted = new Date(d.getTime() + OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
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
  const [y, m] = yearMonth.split('-').map(Number);
  return {
    start: new Date(Date.UTC(y, m - 1, 1, 0, 0, 0) - OFFSET_MS),
    end: new Date(Date.UTC(y, m, 1, 0, 0, 0) - OFFSET_MS),
  };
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
  return new Date(Date.UTC(y, m - 1, 15, 12, 0, 0) - OFFSET_MS);
}
