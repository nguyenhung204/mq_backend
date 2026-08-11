import { allocateEvenlyMoney, allocateEvenlyMinor } from './money-alloc';

describe('money-alloc', () => {
  it('allocates 100.00 across 6 without exceeding pool', () => {
    const shares = allocateEvenlyMoney(100, 6);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 2);
    expect(Math.max(...shares)).toBeLessThanOrEqual(16.67);
  });

  it('allocates minor units exactly', () => {
    const parts = allocateEvenlyMinor(10000, 6);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10000);
  });
});
