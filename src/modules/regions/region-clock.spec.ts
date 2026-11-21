import { LEGACY } from '../../common/testing/legacy-settlement-time';
import * as cur from '../commission/settlement-time';
import * as curTaipei from '../../common/taipei-date';
import {
  RegionClock,
  seedRegionClock,
  SEED_REGIONS,
  TW_CLOCK,
} from './region-clock';

/** Deterministic PRNG (mulberry32): the same instants on every run. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HOUR = 3_600_000;
const iso = (d: Date) => d.toISOString();

/** Instants: month / quarter / year boundaries of 1990..2100 at +-1 ms and +-1 h (TW local midnight), plus seeded randoms. */
function instants(): Date[] {
  const out: Date[] = [];
  for (let y = 1990; y <= 2100; y++) {
    for (let m = 0; m < 12; m++) {
      const boundary = Date.UTC(y, m, 1) - 8 * HOUR; // local 00:00 of the 1st in TW
      for (const d of [-HOUR, -1, 0, 1, HOUR]) out.push(new Date(boundary + d));
      const dayStart = Date.UTC(y, m, 15) - 8 * HOUR;
      for (const d of [-1, 0, 1]) out.push(new Date(dayStart + d));
    }
  }
  const rnd = prng(20261121);
  const lo = Date.UTC(1990, 0, 1);
  const span = Date.UTC(2100, 0, 1) - lo;
  for (let i = 0; i < 6000; i++) out.push(new Date(lo + Math.floor(rnd() * span)));
  return out;
}

describe('RegionClock(TW) equals the helpers as they were before C3a (INV-G9)', () => {
  const all = instants();

  it('uses a meaningful number of instants', () => {
    expect(all.length).toBeGreaterThan(10_000);
  });

  it('wallClock / date helpers: the same on every instant', () => {
    for (const d of all) {
      const at = iso(d);
      expect([at, cur.wallClockSettlement(d)]).toEqual([
        at,
        LEGACY.wallClockSettlement(d),
      ]);
      expect([at, curTaipei.taipeiDateString(d)]).toEqual([
        at,
        LEGACY.taipeiDateString(d),
      ]);
      expect([at, iso(curTaipei.taipeiDayStart(d))]).toEqual([
        at,
        iso(LEGACY.taipeiDayStart(d)),
      ]);
      expect([at, cur.periodKeyForInstant(d)]).toEqual([
        at,
        LEGACY.periodKeyForInstant(d),
      ]);
      expect([at, cur.previousQuarterPeriodKey(d)]).toEqual([
        at,
        LEGACY.previousQuarterPeriodKey(d),
      ]);
      expect([at, cur.previousYearMonthSettlement(d)]).toEqual([
        at,
        LEGACY.previousYearMonthSettlement(d),
      ]);
      expect([at, cur.isWeekendSettlement(d)]).toEqual([
        at,
        LEGACY.isWeekendSettlement(d),
      ]);
      expect([at, iso(cur.previousCalendarDaySettlement(d))]).toEqual([
        at,
        iso(LEGACY.previousCalendarDaySettlement(d)),
      ]);
      expect([at, iso(cur.endOfSettlementDay(d))]).toEqual([
        at,
        iso(LEGACY.endOfSettlementDay(d)),
      ]);
      expect([at, iso(cur.midPreviousMonthSettlement(d))]).toEqual([
        at,
        iso(LEGACY.midPreviousMonthSettlement(d)),
      ]);
    }
  });

  it('month / quarter ranges, cutoff, fx lock date: the same for every year-month and quarter 1990..2100', () => {
    for (let y = 1990; y <= 2100; y++) {
      for (let m = 1; m <= 12; m++) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const a = cur.monthRangeSettlement(ym);
        const b = LEGACY.monthRangeSettlement(ym);
        expect([ym, iso(a.start), iso(a.end)]).toEqual([
          ym,
          iso(b.start),
          iso(b.end),
        ]);
      }
      for (let q = 1; q <= 4; q++) {
        const key = `${y}Q${q}`;
        const a = cur.quarterRangeSettlement(key);
        const b = LEGACY.quarterRangeSettlement(key);
        expect([key, iso(a.start), iso(a.end)]).toEqual([
          key,
          iso(b.start),
          iso(b.end),
        ]);
        expect(iso(cur.quarterCutoffAt(key))).toBe(
          iso(LEGACY.quarterCutoffAt(key)),
        );
        expect(iso(cur.fxLockDateSettlement(key))).toBe(
          iso(LEGACY.fxLockDateSettlement(key)),
        );
      }
    }
  });

  it('isQuarterClosed is the same at the +-1 ms edge of every quarter end', () => {
    for (let y = 2020; y <= 2040; y++) {
      for (let q = 1; q <= 4; q++) {
        const key = `${y}Q${q}`;
        const end = LEGACY.quarterRangeSettlement(key).end.getTime();
        for (const d of [-1, 0, 1]) {
          const now = new Date(end + d);
          expect([key, d, cur.isQuarterClosedSettlement(key, now)]).toEqual([
            key,
            d,
            LEGACY.isQuarterClosedSettlement(key, now),
          ]);
        }
      }
    }
  });

  it('list helpers match from many starting instants', () => {
    for (const d of all.filter((_, i) => i % 97 === 0)) {
      expect(cur.listYearMonthsSettlement(14, d)).toEqual(
        LEGACY.listYearMonthsSettlement(14, d),
      );
      for (const n of [1, 4, 16, 40]) {
        expect(cur.listQuarterPeriodKeysSettlement(n, d)).toEqual(
          LEGACY.listQuarterPeriodKeysSettlement(n, d),
        );
      }
    }
  });

  it('quarter ranges on the exact day the quarter turns over (2026Q3 -> Q4)', () => {
    expect(iso(cur.quarterRangeSettlement('2026Q3').end)).toBe(
      '2026-09-30T16:00:00.000Z',
    );
    expect(cur.periodKeyForInstant(new Date('2026-09-30T15:59:59.999Z'))).toBe(
      '2026Q3',
    );
    expect(cur.periodKeyForInstant(new Date('2026-09-30T16:00:00.000Z'))).toBe(
      '2026Q4',
    );
  });

  it('constants and an invalid key keep their old behaviour', () => {
    expect(cur.SETTLEMENT_TIMEZONE).toBe('GMT+8');
    expect(cur.SETTLEMENT_IANA_TZ).toBe('Asia/Taipei');
    expect(cur.SETTLEMENT_UTC_OFFSET_HOURS).toBe(8);
    expect(() => cur.quarterRangeSettlement('2026Q5')).toThrow(
      'Invalid quarter periodKey: 2026Q5',
    );
    expect(() => LEGACY.quarterRangeSettlement('2026Q5')).toThrow(
      'Invalid quarter periodKey: 2026Q5',
    );
  });
});

describe('RegionClock for the other regions', () => {
  const VN = seedRegionClock('VN');
  const MY = seedRegionClock('MY');
  const SG = seedRegionClock('SG');

  it('seeds the four launch regions with their zones', () => {
    expect(SEED_REGIONS.map((r) => [r.code, r.ianaTz])).toEqual([
      ['TW', 'Asia/Taipei'],
      ['VN', 'Asia/Ho_Chi_Minh'],
      ['MY', 'Asia/Kuala_Lumpur'],
      ['SG', 'Asia/Singapore'],
    ]);
    expect(() => seedRegionClock('US')).toThrow();
  });

  it('VN is exactly +7h from UTC, the others +8h, all year', () => {
    for (const month of [0, 3, 6, 9, 11]) {
      const at = new Date(Date.UTC(2026, month, 15, 12));
      expect(VN.offsetMs(at)).toBe(7 * HOUR);
      expect(TW_CLOCK.offsetMs(at)).toBe(8 * HOUR);
      expect(MY.offsetMs(at)).toBe(8 * HOUR);
      expect(SG.offsetMs(at)).toBe(8 * HOUR);
    }
  });

  it('VN local midnight is one hour after TW local midnight (day start)', () => {
    const at = new Date('2026-11-20T10:00:00Z');
    expect(iso(TW_CLOCK.dayStart(at))).toBe('2026-11-19T16:00:00.000Z');
    expect(iso(VN.dayStart(at))).toBe('2026-11-19T17:00:00.000Z');
  });

  it('an order at 2026-09-30 23:30 VN time is in Q3 for VN and in Q4 for TW', () => {
    const at = new Date('2026-09-30T16:30:00.000Z'); // 23:30 VN, 00:30 on 10-01 TW
    expect(VN.wallClock(at)).toEqual({ y: 2026, m: 9, day: 30 });
    expect(TW_CLOCK.wallClock(at)).toEqual({ y: 2026, m: 10, day: 1 });
    expect(VN.quarterKeyOf(at)).toBe('2026Q3');
    expect(TW_CLOCK.quarterKeyOf(at)).toBe('2026Q4');
    expect(iso(VN.quarterRange('2026Q3').end)).toBe('2026-09-30T17:00:00.000Z');
    expect(VN.isQuarterClosed('2026Q3', at)).toBe(false);
    expect(TW_CLOCK.isQuarterClosed('2026Q3', at)).toBe(true);
    expect(iso(VN.quarterCutoff('2026Q3'))).toBe('2026-09-30T16:59:59.999Z');
  });

  it('VN month and quarter ranges are the TW ones shifted by +1 h later (1h less offset)', () => {
    for (let y = 2024; y <= 2030; y++) {
      for (let q = 1; q <= 4; q++) {
        const key = `${y}Q${q}`;
        const a = TW_CLOCK.quarterRange(key);
        const b = VN.quarterRange(key);
        expect(b.start.getTime() - a.start.getTime()).toBe(HOUR);
        expect(b.end.getTime() - a.end.getTime()).toBe(HOUR);
      }
    }
  });

  it('SG and MY calendars equal TW (same zone offset)', () => {
    const rnd = prng(7);
    for (let i = 0; i < 500; i++) {
      const d = new Date(Date.UTC(2020, 0, 1) + Math.floor(rnd() * 8e11));
      expect(SG.wallClock(d)).toEqual(TW_CLOCK.wallClock(d));
      expect(MY.quarterKeyOf(d)).toBe(TW_CLOCK.quarterKeyOf(d));
    }
  });

  it('a zone with daylight saving still finds local midnight (generic path)', () => {
    const ny = new RegionClock('XX', 'America/New_York');
    // 2026-03-08 is the spring-forward day: local midnight is still -05:00, the day is 23 h long
    expect(iso(ny.dayStart(new Date('2026-03-08T15:00:00Z')))).toBe(
      '2026-03-08T05:00:00.000Z',
    );
    expect(iso(ny.dayStart(new Date('2026-03-09T15:00:00Z')))).toBe(
      '2026-03-09T04:00:00.000Z',
    );
  });

  it('an unknown zone is refused at construction', () => {
    expect(() => new RegionClock('XX', 'Nowhere/Land')).toThrow();
  });
});
