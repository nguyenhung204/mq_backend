import { isRealCalendarDateTime } from './order-paid-at.service';

describe('isRealCalendarDateTime (C1-9)', () => {
  it.each(['2024-02-29T10:00:00Z', '2026-04-30T23:59:59+08:00', '2026-12-31T00:00Z', '2026-10-20T12:00:00.123Z'])('accepts %s', (v) => {
    expect(isRealCalendarDateTime(v)).toBe(true);
  });
  it.each([
    '2026-02-30T10:00:00Z', '2025-02-29T10:00:00Z', '2026-04-31T10:00:00Z', '2026-13-01T10:00:00Z', '2026-00-10T10:00:00Z',
    '2026-10-00T10:00:00Z', '2026-10-20T24:00:00Z', '2026-10-20T10:60:00Z', '2026-10-20T10:00:60Z', 'garbage',
  ])('rejects %s', (v) => {
    expect(isRealCalendarDateTime(v)).toBe(false);
  });
});
