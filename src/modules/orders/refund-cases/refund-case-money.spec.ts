import {
  centsToDecimal,
  decimalToCents,
  displayCentsFor,
} from './refund-case-money';

describe('refund case money (integer cents, no floats)', () => {
  it('round-trips decimal strings', () => {
    for (const v of ['0.01', '1.00', '1234.50', '99999999999999.99']) {
      expect(centsToDecimal(decimalToCents(v))).toBe(
        Number(v) === 1234.5 ? '1234.50' : v,
      );
    }
    expect(decimalToCents('5')).toBe(500n);
    expect(decimalToCents('5.1')).toBe(510n);
    expect(centsToDecimal(5n)).toBe('0.05');
    expect(centsToDecimal(-1250n)).toBe('-12.50');
  });

  it.each(['', '-1', '1.234', 'abc', '1e3', '1,5', ' 1', '1.'])(
    'rejects %j',
    (v) => {
      expect(() => decimalToCents(v)).toThrow();
    },
  );

  const base = {
    orderTotalCents: 10000n,
    displayTotal: '3.34',
    fxRate: '0.03340000',
    displayCurrency: 'USD',
  };

  it('a full refund is exactly the stored display total', () => {
    expect(displayCentsFor({ ...base, refundCents: 10000n })).toBe(334n);
  });

  it('a partial refund is refund x locked fx rounded half up on integers', () => {
    // 25.00 TWD x 0.0334 = 0.835 -> 0.84 (half up), 33.33 x 0.0334 = 1.113222 -> 1.11
    expect(displayCentsFor({ ...base, refundCents: 2500n })).toBe(84n);
    expect(displayCentsFor({ ...base, refundCents: 3333n })).toBe(111n);
    // 1 cent of TWD at fx 30 = 30 cents
    expect(displayCentsFor({ ...base, fxRate: '30', refundCents: 1n })).toBe(
      30n,
    );
  });

  it('no snapshot, no display amount', () => {
    expect(
      displayCentsFor({ ...base, refundCents: 1n, fxRate: null }),
    ).toBeNull();
    expect(
      displayCentsFor({ ...base, refundCents: 1n, displayCurrency: null }),
    ).toBeNull();
    expect(
      displayCentsFor({ ...base, refundCents: 1n, displayTotal: null }),
    ).toBeNull();
    expect(
      displayCentsFor({ ...base, refundCents: 1n, fxRate: '0' }),
    ).toBeNull();
    expect(
      displayCentsFor({ ...base, refundCents: 1n, fxRate: '1e-3' }),
    ).toBeNull();
  });
});
