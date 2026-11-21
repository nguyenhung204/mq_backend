/* eslint-disable @typescript-eslint/no-unused-vars -- frozen verbatim copy: two constants it declares are not read here */
/**
 * C3a INV-G9: the oracle of the regression spec region-clock.spec.ts: the helpers as they were before C3a. The block `legacy()` below is a FROZEN VERBATIM COPY of those two files at
 * a84fe54 (only `export` removed): do not edit it, it is the oracle.
 */
function legacy() {
  /**
   * Commission settlement calendar — customer-signed TIME-001 as GMT+8.
   * IANA zone Asia/Taipei (no DST) matches GMT+8 year-round for TW/VN ops.
   */
  const SETTLEMENT_TIMEZONE = 'GMT+8' as const;
  const SETTLEMENT_IANA_TZ = 'Asia/Taipei' as const;
  const SETTLEMENT_UTC_OFFSET_HOURS = 8;
  const OFFSET_MS = SETTLEMENT_UTC_OFFSET_HOURS * 60 * 60 * 1000;

  /** Wall-clock Y/M/D in the settlement timezone. */
  function wallClockSettlement(d = new Date()): {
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
  function previousYearMonthSettlement(d = new Date()): string {
    const { y, m } = wallClockSettlement(d);
    const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
    return `${prev.y}-${String(prev.m).padStart(2, '0')}`;
  }

  /**
   * Half-open period [start, end) for a settlement calendar month.
   * e.g. 2026-06 → [2026-05-31T16:00:00.000Z, 2026-06-30T16:00:00.000Z)
   */
  function monthRangeSettlement(yearMonth: string): {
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
  function listYearMonthsSettlement(monthsBack: number, now = new Date()): string[] {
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
  function midPreviousMonthSettlement(now = new Date()): Date {
    const ym = previousYearMonthSettlement(now);
    const [y, m] = ym.split('-').map(Number);
    // 15th 12:00 local GMT+8
    return new Date(Date.UTC(y, m - 1, 15, 12, 0, 0) - OFFSET_MS);
  }

  const QUARTER_PERIOD_RE = /^(\d{4})Q([1-4])$/;

  function isQuarterPeriodKey(periodKey: string): boolean {
    return QUARTER_PERIOD_RE.test(periodKey);
  }

  function formatQuarterPeriodKey(year: number, quarter: number): string {
    if (quarter < 1 || quarter > 4) {
      throw new Error(`Invalid quarter: ${quarter}`);
    }
    return `${year}Q${quarter}`;
  }

  function parseQuarterPeriodKey(periodKey: string): {
    year: number;
    quarter: number;
  } {
    const m = QUARTER_PERIOD_RE.exec(periodKey);
    if (!m) {
      throw new Error(`Invalid quarter periodKey: ${periodKey}`);
    }
    return { year: Number(m[1]), quarter: Number(m[2]) };
  }

  function periodKeyFromYearMonth(yearMonth: string): string {
    const [y, m] = yearMonth.split('-').map(Number);
    if (!y || !m || m < 1 || m > 12) {
      throw new Error(`Invalid yearMonth: ${yearMonth}`);
    }
    return formatQuarterPeriodKey(y, Math.ceil(m / 3));
  }

  /** Quarter containing `d` in settlement TZ. */
  function periodKeyForInstant(d = new Date()): string {
    const { y, m } = wallClockSettlement(d);
    return formatQuarterPeriodKey(y, Math.ceil(m / 3));
  }

  /** Previous calendar quarter in settlement TZ as `yyyyQn`. */
  function previousQuarterPeriodKey(d = new Date()): string {
    const { y, m } = wallClockSettlement(d);
    const q = Math.ceil(m / 3);
    if (q === 1) return formatQuarterPeriodKey(y - 1, 4);
    return formatQuarterPeriodKey(y, q - 1);
  }

  /**
   * True when the settlement quarter has fully closed (now >= quarter end).
   * Admin / cron should only settle closed quarters so GMV is not underpaid.
   */
  function isQuarterClosedSettlement(
    periodKey: string,
    now = new Date(),
  ): boolean {
    return now.getTime() >= quarterRangeSettlement(periodKey).end.getTime();
  }

  /**
   * Half-open [start, end) for a settlement calendar quarter.
   * e.g. 2026Q2 → [2026-03-31T16:00:00.000Z, 2026-06-30T16:00:00.000Z)
   */
  function quarterRangeSettlement(periodKey: string): {
    start: Date;
    end: Date;
  } {
    const { year, quarter } = parseQuarterPeriodKey(periodKey);
    const startMonth = (quarter - 1) * 3; // 0-indexed
    return {
      start: new Date(Date.UTC(year, startMonth, 1, 0, 0, 0) - OFFSET_MS),
      end: new Date(Date.UTC(year, startMonth + 3, 1, 0, 0, 0) - OFFSET_MS),
    };
  }

  /** Last instant of the quarter (cutoff for rank freeze). */
  function quarterCutoffAt(periodKey: string): Date {
    return new Date(quarterRangeSettlement(periodKey).end.getTime() - 1);
  }

  /** First calendar day of the next quarter in settlement TZ (FX lock date). */
  function fxLockDateSettlement(periodKey: string): Date {
    return quarterRangeSettlement(periodKey).end;
  }

  function monthsInQuarter(periodKey: string): string[] {
    const { year, quarter } = parseQuarterPeriodKey(periodKey);
    const startMonth = (quarter - 1) * 3 + 1;
    return [0, 1, 2].map(
      (i) => `${year}-${String(startMonth + i).padStart(2, '0')}`,
    );
  }

  function listQuarterPeriodKeysSettlement(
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

  function isWeekendSettlement(d: Date): boolean {
    const { y, m, day } = wallClockSettlement(d);
    const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
    return dow === 0 || dow === 6;
  }

  /** Previous settlement-TZ calendar day at local 00:00. */
  function previousCalendarDaySettlement(d: Date): Date {
    const { y, m, day } = wallClockSettlement(d);
    return new Date(Date.UTC(y, m - 1, day, 0, 0, 0) - OFFSET_MS - 24 * 60 * 60 * 1000);
  }

  function endOfSettlementDay(d: Date): Date {
    const { y, m, day } = wallClockSettlement(d);
    return new Date(Date.UTC(y, m - 1, day + 1, 0, 0, 0) - OFFSET_MS - 1);
  }

  /**
   * Asia/Taipei calendar helpers. Taipei is UTC+8 all year (no DST), so a fixed
   * shift is exact. Used by the daily jobs that are defined on the Taipei day.
   */
  const TAIPEI_OFFSET_MS = 8 * 3600_000;

  /** YYYY-MM-DD of `now` on the Asia/Taipei calendar. */
  function taipeiDateString(now: Date): string {
    return new Date(now.getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
  }

  /** The instant at which the Taipei calendar day containing `now` began (00:00 Taipei). */
  function taipeiDayStart(now: Date): Date {
    const local = new Date(now.getTime() + TAIPEI_OFFSET_MS);
    const midnightLocal = Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate(),
    );
    return new Date(midnightLocal - TAIPEI_OFFSET_MS);
  }
  return { endOfSettlementDay, formatQuarterPeriodKey, fxLockDateSettlement, isQuarterClosedSettlement, isQuarterPeriodKey, isWeekendSettlement, listQuarterPeriodKeysSettlement, listYearMonthsSettlement, midPreviousMonthSettlement, monthRangeSettlement, monthsInQuarter, parseQuarterPeriodKey, periodKeyForInstant, periodKeyFromYearMonth, previousCalendarDaySettlement, previousQuarterPeriodKey, previousYearMonthSettlement, quarterCutoffAt, quarterRangeSettlement, taipeiDateString, taipeiDayStart, wallClockSettlement };
}
export const LEGACY = legacy();
