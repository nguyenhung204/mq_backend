import { fromCents, toCents } from './refund-reversal-math';

describe('refund-reversal-math (C1-1, INV-C)', () => {
  it('toCents / fromCents round trip plain 2-decimal strings', () => {
    expect(toCents('12.3')).toBe(1230n);
    expect(toCents('0.07')).toBe(7n);
    expect(toCents(12.34)).toBe(1234n);
    expect(fromCents(1234n)).toBe('12.34');
    expect(fromCents(7n)).toBe('0.07');
    expect(fromCents(0n)).toBe('0.00');
    expect(fromCents(-5n)).toBe('-0.05');
  });

  it('is exact beyond 2^53', () => {
    expect(fromCents(toCents('90071992547409.93'))).toBe('90071992547409.93');
  });
});
