import {
  isQuarterClosedSettlement,
  isQuarterPeriodKey,
  monthsInQuarter,
  periodKeyFromYearMonth,
  previousQuarterPeriodKey,
  quarterCutoffAt,
  quarterRangeSettlement,
} from './settlement-time';

describe('settlement-time quarters', () => {
  it('parses yearMonth into periodKey', () => {
    expect(periodKeyFromYearMonth('2026-04')).toBe('2026Q2');
    expect(periodKeyFromYearMonth('2026-06')).toBe('2026Q2');
    expect(periodKeyFromYearMonth('2026-01')).toBe('2026Q1');
    expect(periodKeyFromYearMonth('2026-12')).toBe('2026Q4');
    expect(isQuarterPeriodKey('2026Q2')).toBe(true);
    expect(isQuarterPeriodKey('2026-06')).toBe(false);
  });

  it('Q2 2026 is half-open GMT+8 Apr 1 → Jul 1', () => {
    const { start, end } = quarterRangeSettlement('2026Q2');
    expect(start.toISOString()).toBe('2026-03-31T16:00:00.000Z');
    expect(end.toISOString()).toBe('2026-06-30T16:00:00.000Z');
    expect(monthsInQuarter('2026Q2')).toEqual(['2026-04', '2026-05', '2026-06']);
    expect(quarterCutoffAt('2026Q2').toISOString()).toBe(
      '2026-06-30T15:59:59.999Z',
    );
  });

  it('previousQuarterPeriodKey from 1 Jul 2026 02:00 Taipei is 2026Q2', () => {
    const d = new Date('2026-06-30T18:00:00.000Z'); // 02:00 Jul 1 Taipei
    expect(previousQuarterPeriodKey(d)).toBe('2026Q2');
  });

  it('isQuarterClosedSettlement only after quarter end', () => {
    const midQ2 = new Date('2026-05-15T00:00:00.000Z');
    const justClosed = new Date('2026-06-30T16:00:00.000Z'); // Jul 1 00:00 Taipei
    expect(isQuarterClosedSettlement('2026Q2', midQ2)).toBe(false);
    expect(isQuarterClosedSettlement('2026Q2', justClosed)).toBe(true);
  });
});
