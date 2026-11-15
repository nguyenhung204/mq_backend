import { taipeiDateString, taipeiDayStart } from './taipei-date';

describe('taipei-date', () => {
  it('taipeiDateString follows the Taipei calendar, not UTC', () => {
    expect(taipeiDateString(new Date('2026-11-15T15:59:59Z'))).toBe('2026-11-15');
    expect(taipeiDateString(new Date('2026-11-15T16:00:00Z'))).toBe('2026-11-16');
    expect(taipeiDateString(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
    expect(taipeiDateString(new Date('2024-02-28T16:00:00Z'))).toBe('2024-02-29');
  });

  it('taipeiDayStart is 00:00 Taipei of the same Taipei day', () => {
    expect(taipeiDayStart(new Date('2026-11-15T15:59:59Z')).toISOString()).toBe('2026-11-14T16:00:00.000Z');
    expect(taipeiDayStart(new Date('2026-11-15T16:00:00Z')).toISOString()).toBe('2026-11-15T16:00:00.000Z');
    expect(taipeiDayStart(new Date('2026-11-15T23:00:00Z')).toISOString()).toBe('2026-11-15T16:00:00.000Z');
  });
});
