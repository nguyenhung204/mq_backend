import { buildWindowPeriods, quarterLockAtFor, quarterLockState, quartersBetween } from './dividend-quarter';

const at = (s: string) => new Date(s);

describe('quarter lock (R2c / R8)', () => {
  // Q3 2026 ends 2026-10-01 00:00 Taipei = 2026-09-30T16:00:00Z
  it('XX = 0: locks at 00:01 Taipei of the day after the quarter end', () => {
    expect(quarterLockAtFor('2026Q3', 0).toISOString()).toBe('2026-09-30T16:01:00.000Z');
  });

  it('XX = 15: locks at 00:01 of day T+XX+1 (T = 30 Sep -> 16 Oct)', () => {
    expect(quarterLockAtFor('2026Q3', 15).toISOString()).toBe('2026-10-15T16:01:00.000Z'); // 16 Oct 00:01 Taipei
  });

  const periods = buildWindowPeriods([], 0);
  it('boundary: 1 ms before the lock is editable, exactly at it is locked', () => {
    expect(quarterLockState('2026Q3', at('2026-09-30T16:00:59.999Z'), periods).locked).toBe(false);
    expect(quarterLockState('2026Q3', at('2026-09-30T16:01:00.000Z'), periods).locked).toBe(true);
  });

  it('the current quarter is never locked', () => {
    expect(quarterLockState('2026Q4', at('2026-11-15T00:00:00Z'), periods).locked).toBe(false);
  });

  it('a quarter that ended long ago is locked', () => {
    expect(quarterLockState('2025Q1', at('2026-11-15T00:00:00Z'), periods).locked).toBe(true);
  });

  it('XX = 15 keeps the quarter open for 15 more days', () => {
    const p = buildWindowPeriods([], 15);
    expect(quarterLockState('2026Q3', at('2026-10-15T16:00:59.999Z'), p).locked).toBe(false);
    expect(quarterLockState('2026Q3', at('2026-10-15T16:01:00.000Z'), p).locked).toBe(true);
  });

  it('raising XX after a quarter locked does NOT reopen it', () => {
    // XX was 0 (never set) until 2026-10-05, then raised to 30
    const hist = [{ oldValue: null, newValue: 30, at: at('2026-10-05T00:00:00Z') }];
    const p = buildWindowPeriods(hist, 30);
    const now = at('2026-10-06T00:00:00Z');
    expect(quarterLockState('2026Q3', now, p).locked).toBe(true); // locked at 01 Oct 00:01 under XX = 0
    expect(quarterLockState('2026Q3', now, p).lockAt.toISOString()).toBe('2026-09-30T16:01:00.000Z');
    // Q4 (ends 1 Jan) is governed by XX = 30 now
    expect(quarterLockState('2026Q4', at('2027-01-20T00:00:00Z'), p).locked).toBe(false);
    expect(quarterLockState('2026Q4', at('2027-02-02T00:00:00Z'), p).locked).toBe(true);
  });

  it('raising XX BEFORE the lock instant keeps the quarter open (the lock had not happened yet)', () => {
    const hist = [{ oldValue: null, newValue: 30, at: at('2026-09-30T00:00:00Z') }];
    const p = buildWindowPeriods(hist, 30);
    expect(quarterLockState('2026Q3', at('2026-10-10T00:00:00Z'), p).locked).toBe(false);
  });

  it('lowering XX locks at the moment of the change when the old lock time is still ahead', () => {
    const hist = [
      { oldValue: null, newValue: 30, at: at('2026-09-01T00:00:00Z') },
      { oldValue: 30, newValue: 0, at: at('2026-10-10T00:00:00Z') },
    ];
    const p = buildWindowPeriods(hist, 0);
    expect(quarterLockState('2026Q3', at('2026-10-09T00:00:00Z'), p).locked).toBe(false);
    const s = quarterLockState('2026Q3', at('2026-10-11T00:00:00Z'), p);
    expect(s.locked).toBe(true);
    expect(s.lockAt.toISOString()).toBe('2026-10-10T00:00:00.000Z');
  });

  it('history rows may arrive newest first', () => {
    const hist = [
      { oldValue: 30, newValue: 0, at: at('2026-10-10T00:00:00Z') },
      { oldValue: null, newValue: 30, at: at('2026-09-01T00:00:00Z') },
    ];
    expect(buildWindowPeriods(hist, 0).map((p) => p.days)).toEqual([0, 30, 0]);
  });

  it('quartersBetween spans year ends', () => {
    expect(quartersBetween('2026Q3', '2027Q1')).toEqual(['2026Q3', '2026Q4', '2027Q1']);
    expect(quartersBetween('2026Q4', '2026Q4')).toEqual(['2026Q4']);
    expect(quartersBetween('2027Q1', '2026Q4')).toEqual([]);
  });
});
