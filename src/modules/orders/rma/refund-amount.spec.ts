import { centsToMoney, decideRefundCents, isFullRefund, isMoneyString, moneyToCents } from './refund-amount';

describe('refund-amount (R3 exact cents)', () => {
  it.each([
    ['0', 0],
    ['1', 100],
    ['1.5', 150],
    ['1234.50', 123450],
    ['0.07', 7],
    ['999999999999.99', 99999999999999],
  ])('moneyToCents(%s) = %i', (s, c) => expect(moneyToCents(s)).toBe(c));

  it.each(['-1', '1.234', '1e3', ' 1', '', '.5', '1,5', 'NaN', '1234567890123'])(
    'rejects %p',
    (s) => {
      expect(isMoneyString(s)).toBe(false);
      expect(() => moneyToCents(s)).toThrow();
    },
  );

  it('never goes through floats: 0.1 + 0.2 style amounts stay exact', () => {
    expect(moneyToCents('1.15')).toBe(115);
    expect(moneyToCents('4.35')).toBe(435);
    expect(centsToMoney(moneyToCents('4.35'))).toBe('4.35');
  });

  it.each([
    [0, '0.00'],
    [5, '0.05'],
    [100, '1.00'],
    [123450, '1234.50'],
  ])('centsToMoney(%i) = %s', (c, s) => expect(centsToMoney(c)).toBe(s));

  describe('decideRefundCents', () => {
    it('defaults to the whole remaining amount', () => {
      expect(decideRefundCents('1000.00', 0)).toEqual({ refundCents: 100000, totalCents: 100000, priorCents: 0 });
      expect(decideRefundCents('1000.00', 40000)?.refundCents).toBe(60000);
    });
    it('accepts anything from 0.01 up to the remaining amount', () => {
      expect(decideRefundCents('1000.00', 0, '0.01')?.refundCents).toBe(1);
      expect(decideRefundCents('1000.00', 0, '1000')?.refundCents).toBe(100000);
      expect(decideRefundCents('1000.00', 40000, '600.00')?.refundCents).toBe(60000);
    });
    it('rejects zero, above the remaining amount, or nothing left', () => {
      expect(decideRefundCents('1000.00', 0, '0')).toBeNull();
      expect(decideRefundCents('1000.00', 0, '0.00')).toBeNull();
      expect(decideRefundCents('1000.00', 0, '1000.01')).toBeNull();
      expect(decideRefundCents('1000.00', 40000, '600.01')).toBeNull();
      expect(decideRefundCents('1000.00', 100000)).toBeNull();
    });
  });

  it('isFullRefund: full only when earlier + this refund cover the total', () => {
    expect(isFullRefund(100000, 0, 100000)).toBe(true);
    expect(isFullRefund(100000, 0, 99999)).toBe(false);
    expect(isFullRefund(100000, 40000, 60000)).toBe(true);
    expect(isFullRefund(100000, 40000, 59999)).toBe(false);
  });
});
