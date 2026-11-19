import { capViolations, holdingsAt, SlotEntryLite, totalSlots } from './dividend-slots';

const e = (seq: number, userId: string, quarter: string, slots: number, expiresAt: Date | null = null): SlotEntryLite => ({
  seq,
  userId,
  quarter,
  slots,
  expiresAt,
});

describe('slot holdings per quarter (R2c)', () => {
  it('doc example: 1 slot at the start of the quarter and 3 at the end -> 3 are used', () => {
    const entries = [e(1, 'A', '2026Q4', 1), e(2, 'A', '2026Q4', 3)];
    expect(holdingsAt(entries, '2026Q4').get('A')?.slots).toBe(3);
  });

  it('doc example: an admin correction replaces the wrong number', () => {
    const entries = [e(1, 'A', '2026Q4', 10), e(2, 'A', '2026Q4', 7)];
    expect(holdingsAt(entries, '2026Q4').get('A')?.slots).toBe(7);
  });

  it('a version carries forward to later quarters until a newer one exists', () => {
    const entries = [e(1, 'A', '2026Q3', 4), e(2, 'A', '2027Q1', 6)];
    expect(holdingsAt(entries, '2026Q3').get('A')?.slots).toBe(4);
    expect(holdingsAt(entries, '2026Q4').get('A')?.slots).toBe(4);
    expect(holdingsAt(entries, '2027Q1').get('A')?.slots).toBe(6);
    expect(holdingsAt(entries, '2026Q2').get('A')).toBeUndefined();
  });

  it('a correction written later for an older quarter does not override a newer quarter', () => {
    const entries = [e(1, 'A', '2026Q4', 9), e(2, 'A', '2026Q3', 2)]; // seq 2 is newer but quarter Q3
    expect(holdingsAt(entries, '2026Q4').get('A')?.slots).toBe(9);
    expect(holdingsAt(entries, '2026Q3').get('A')?.slots).toBe(2);
  });

  it('expired slots count 0 and an older version is not resurrected', () => {
    // Q4 ends at 2027-01-01 00:00 Taipei = 2026-12-31T16:00:00Z
    const entries = [
      e(1, 'A', '2026Q2', 8),
      e(2, 'A', '2026Q3', 5, new Date('2026-12-31T16:00:00.000Z')),
      e(3, 'B', '2026Q3', 5, new Date('2026-12-31T16:00:00.001Z')),
    ];
    expect(holdingsAt(entries, '2026Q3').get('A')?.slots).toBe(5); // still valid at the end of Q3
    expect(holdingsAt(entries, '2026Q4').get('A')?.slots).toBe(0); // expired exactly at the end instant
    expect(holdingsAt(entries, '2026Q4').get('B')?.slots).toBe(5); // 1 ms after the end instant
    expect(totalSlots(holdingsAt(entries, '2026Q4'))).toBe(5);
  });

  it('caps: only a write that makes something larger AND above the cap is rejected', () => {
    const before = [e(1, 'A', '2026Q4', 8), e(2, 'B', '2026Q4', 4)];
    const caps = { maxSlotsPerAccount: 10, maxTotalSlots: 15 };
    const q = ['2026Q4'];
    expect(capViolations(before, [...before, e(3, 'A', '2026Q4', 10)], q, caps)).toEqual([]); // 10 + 4 = 14 <= 15 and 10 <= 10: fine
    expect(capViolations(before, [...before, e(3, 'A', '2026Q4', 11)], q, caps).map((v) => v.kind)).toEqual(['account']);
    expect(capViolations(before, [...before, e(3, 'B', '2026Q4', 8)], q, caps).map((v) => v.kind)).toEqual(['total']);
    // lowering while a (newer) cap is already exceeded is allowed
    const over = [e(1, 'A', '2026Q4', 20)];
    expect(capViolations(over, [...over, e(2, 'A', '2026Q4', 15)], q, caps)).toEqual([]);
    // no cap configured
    expect(capViolations(before, [...before, e(3, 'A', '2026Q4', 999)], q, { maxSlotsPerAccount: null, maxTotalSlots: null })).toEqual([]);
  });

  it('C1-6: the 100-slot default cap binds new writes only; an existing larger allocation is untouched', () => {
    const caps = { maxSlotsPerAccount: 100, maxTotalSlots: null };
    const q = ['2026Q4'];
    const small = [e(1, 'A', '2026Q4', 10)];
    expect(capViolations(small, [...small, e(2, 'A', '2026Q4', 100)], q, caps)).toEqual([]);
    expect(capViolations(small, [...small, e(2, 'A', '2026Q4', 101)], q, caps).map((v) => v.kind)).toEqual(['account']);
    // an allocation made before the cap existed (150) is not violated by an unrelated write ...
    const legacy = [e(1, 'A', '2026Q4', 150), e(2, 'B', '2026Q4', 5)];
    expect(capViolations(legacy, [...legacy, e(3, 'B', '2026Q4', 6)], q, caps)).toEqual([]);
    // ... nor by lowering or keeping it, but it cannot grow
    expect(capViolations(legacy, [...legacy, e(3, 'A', '2026Q4', 120)], q, caps)).toEqual([]);
    expect(capViolations(legacy, [...legacy, e(3, 'A', '2026Q4', 150)], q, caps)).toEqual([]);
    expect(capViolations(legacy, [...legacy, e(3, 'A', '2026Q4', 151)], q, caps).map((v) => v.kind)).toEqual(['account']);
  });
});
