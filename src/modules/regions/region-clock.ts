/**
 * C3a: the calendar of one region. Pure (no Nest, no database): it is built from an IANA zone name and answers
 * "which local day / month / quarter is this instant in" and "which instants bound that period".
 *
 * Two kinds of clock:
 *  - FIXED offset (the four launch regions: TW +08:00, VN +07:00, MY +08:00, SG +08:00). The client contract is a signed
 *    constant (TW = GMT+8, TIME-001), not "whatever the tz database says", so these clocks do not follow IANA history
 *    (Taiwan had DST in 1974/75/79) and give exactly the old fixed-offset helpers' results on EVERY instant. No Intl call.
 *  - IANA zone (a region added later by inserting a row, `new RegionClock(code, 'Area/City')`): the offset is read from the
 *    zone for the instant in question and local midnight is found by one refinement, so DST zones work.
 * `settlement-time.ts` and `taipei-date.ts` call the TW fixed clock, so their results do not change.
 */

/** Region catalog used when no database is at hand (the same four rows the migration seeds). */
export const DEFAULT_REGION_CODE = 'TW' as const;
export const SEED_REGIONS = [
  { code: 'TW', name: 'Taiwan', ianaTz: 'Asia/Taipei', utcOffsetMinutes: 480 },
  { code: 'VN', name: 'Vietnam', ianaTz: 'Asia/Ho_Chi_Minh', utcOffsetMinutes: 420 },
  { code: 'MY', name: 'Malaysia', ianaTz: 'Asia/Kuala_Lumpur', utcOffsetMinutes: 480 },
  { code: 'SG', name: 'Singapore', ianaTz: 'Asia/Singapore', utcOffsetMinutes: 480 },
] as const;

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function formatterFor(ianaTz: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(ianaTz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaTz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    FORMATTERS.set(ianaTz, f);
  }
  return f;
}

const QUARTER_RE = /^(\d{4})Q([1-4])$/;

export class RegionClock {
  /**
   * @param fixedOffsetMinutes when given the clock is a constant offset (no Intl, no history); otherwise the offset
   *   follows the IANA zone.
   */
  constructor(
    readonly code: string,
    readonly ianaTz: string,
    readonly fixedOffsetMinutes?: number,
  ) {
    if (fixedOffsetMinutes === undefined) formatterFor(ianaTz); // throws RangeError for an unknown zone, at construction
  }

  /** Offset from UTC at `at`, in ms (TW: always +8h). */
  offsetMs(at: Date): number {
    if (this.fixedOffsetMinutes !== undefined) return this.fixedOffsetMinutes * 60_000;
    const parts = formatterFor(this.ianaTz).formatToParts(at);
    const get = (t: string) =>
      Number(parts.find((p) => p.type === t)?.value ?? 0);
    const local = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
    return local - Math.floor(at.getTime() / 1000) * 1000;
  }

  /**
   * The instant at which the local wall clock reads y-m-d h:mi:s (month / day may overflow, like Date.UTC).
   * Zones without DST: exact. With DST: the later of two candidates in a repeated hour, none in a skipped hour.
   */
  localToInstant(
    y: number,
    m: number,
    day: number,
    h = 0,
    mi = 0,
    s = 0,
  ): Date {
    const naive = Date.UTC(y, m - 1, day, h, mi, s);
    const first = naive - this.offsetMs(new Date(naive));
    return new Date(naive - this.offsetMs(new Date(first)));
  }

  /** Wall-clock Y/M/D in the region. */
  wallClock(d = new Date()): { y: number; m: number; day: number } {
    const shifted = new Date(d.getTime() + this.offsetMs(d));
    return {
      y: shifted.getUTCFullYear(),
      m: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
    };
  }

  /** YYYY-MM-DD of `d` on the region calendar. */
  dateString(d: Date): string {
    return new Date(d.getTime() + this.offsetMs(d)).toISOString().slice(0, 10);
  }

  /** The instant the region calendar day containing `d` began (local 00:00). */
  dayStart(d: Date): Date {
    const { y, m, day } = this.wallClock(d);
    return this.localToInstant(y, m, day);
  }

  /** Last millisecond of the local day containing `d`. */
  endOfDay(d: Date): Date {
    const { y, m, day } = this.wallClock(d);
    return new Date(this.localToInstant(y, m, day + 1).getTime() - 1);
  }

  /** Local 00:00 of the day before the one containing `d`. */
  previousDayStart(d: Date): Date {
    const { y, m, day } = this.wallClock(d);
    return this.localToInstant(y, m, day - 1);
  }

  isWeekend(d: Date): boolean {
    const { y, m, day } = this.wallClock(d);
    const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
    return dow === 0 || dow === 6;
  }

  /** Half-open [start, end) of a local calendar month `yyyy-mm`. */
  monthRange(yearMonth: string): { start: Date; end: Date } {
    const [y, m] = yearMonth.split('-').map(Number);
    return {
      start: this.localToInstant(y, m, 1),
      end: this.localToInstant(y, m + 1, 1),
    };
  }

  /** Half-open [start, end) of a local calendar quarter `yyyyQn`. */
  quarterRange(periodKey: string): { start: Date; end: Date } {
    const q = QUARTER_RE.exec(periodKey);
    if (!q) throw new Error(`Invalid quarter periodKey: ${periodKey}`);
    const year = Number(q[1]);
    const startMonth = (Number(q[2]) - 1) * 3 + 1; // 1-indexed month
    return {
      start: this.localToInstant(year, startMonth, 1),
      end: this.localToInstant(year, startMonth + 3, 1),
    };
  }

  /** Quarter key `yyyyQn` containing `d` on the region calendar. */
  quarterKeyOf(d = new Date()): string {
    const { y, m } = this.wallClock(d);
    return `${y}Q${Math.ceil(m / 3)}`;
  }

  /** Quarter key before the one containing `d`. */
  previousQuarterKey(d = new Date()): string {
    const { y, m } = this.wallClock(d);
    const q = Math.ceil(m / 3);
    return q === 1 ? `${y - 1}Q4` : `${y}Q${q - 1}`;
  }

  /** Local `yyyy-mm` of `d`. */
  yearMonthOf(d = new Date()): string {
    const { y, m } = this.wallClock(d);
    return `${y}-${String(m).padStart(2, '0')}`;
  }

  /** Last instant of the quarter (the cutoff for the rank freeze). */
  quarterCutoff(periodKey: string): Date {
    return new Date(this.quarterRange(periodKey).end.getTime() - 1);
  }

  /** True when the quarter has fully closed in this region (now >= quarter end). */
  isQuarterClosed(periodKey: string, now = new Date()): boolean {
    return now.getTime() >= this.quarterRange(periodKey).end.getTime();
  }
}

/** Clocks of the seed regions, for code that has no database (the TW clock backs the legacy helpers). */
const SEED_CLOCKS = new Map<string, RegionClock>(
  SEED_REGIONS.map((r) => [r.code, new RegionClock(r.code, r.ianaTz, r.utcOffsetMinutes)]),
);

/** Clock of a seed region (TW, VN, MY, SG); throws for any other code (those come from RegionsService). */
export function seedRegionClock(code: string): RegionClock {
  const c = SEED_CLOCKS.get(code);
  if (!c) throw new Error(`No built-in clock for region ${code}`);
  return c;
}

export const TW_CLOCK: RegionClock = seedRegionClock(DEFAULT_REGION_CODE);
