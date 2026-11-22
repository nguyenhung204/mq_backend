import {
  addCents,
  centsBigIntToString,
  mulCentsInt,
  parseDecimalToCentsBigInt,
  parseStrictDecimalString,
  subCents,
} from './money.util';

describe('money.util', () => {
  describe('parseStrictDecimalString', () => {
    it.each([
      ['10', '10.00', 1000n],
      ['10.5', '10.50', 1050n],
      ['10.50', '10.50', 1050n],
      ['0.01', '0.01', 1n],
      ['999999999999.99', '999999999999.99', 99999999999999n],
      [15.5, '15.50', 1550n],
      [100, '100.00', 10000n],
    ])('accepts valid positive %p -> %s', (input, canonical, scaled) => {
      const res = parseStrictDecimalString(input);
      expect(res).toEqual({
        ok: true,
        canonical,
        scaled,
        decimals: 2,
      });
    });

    it.each([
      '',
      '   ',
      ' 10',
      '10 ',
      '+5',
      '.5',
      '5.',
      '1e5',
      '1E-3',
      '1,000',
      '1.2.3',
      'NT$100',
      '12abc',
      'NaN',
      'Infinity',
      '-Infinity',
      null,
      undefined,
      true,
      false,
      [],
      {},
      NaN,
      Infinity,
      -Infinity,
    ])('rejects invalid input %p with AMOUNT_INVALID', (input) => {
      const res = parseStrictDecimalString(input);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('AMOUNT_INVALID');
      }
    });

    it('rejects 0 and negative by default with AMOUNT_NOT_POSITIVE', () => {
      for (const bad of ['0', '0.00', '-0.01', '-100', 0, -5]) {
        const res = parseStrictDecimalString(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('AMOUNT_NOT_POSITIVE');
        }
      }
    });

    it('allows 0 when allowZero: true and negative when allowNegative: true', () => {
      expect(parseStrictDecimalString('0', { allowZero: true })).toEqual({
        ok: true,
        canonical: '0.00',
        scaled: 0n,
        decimals: 2,
      });
      expect(
        parseStrictDecimalString('-12.34', { allowNegative: true }),
      ).toEqual({
        ok: true,
        canonical: '-12.34',
        scaled: -1234n,
        decimals: 2,
      });
    });

    it('rejects excess decimals with AMOUNT_TOO_MANY_DECIMALS (never rounds)', () => {
      for (const bad of ['0.001', '1.005', '10.999']) {
        const res = parseStrictDecimalString(bad, { maxDecimals: 2 });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('AMOUNT_TOO_MANY_DECIMALS');
        }
      }
      const res0 = parseStrictDecimalString('10.5', { maxDecimals: 0 });
      expect(res0.ok).toBe(false);
      if (!res0.ok) {
        expect(res0.code).toBe('AMOUNT_TOO_MANY_DECIMALS');
      }
    });

    it('rejects values above maxValue or below negative minValue with AMOUNT_TOO_LARGE', () => {
      const tooBig = parseStrictDecimalString('1000000000000.00');
      expect(tooBig.ok).toBe(false);
      if (!tooBig.ok) expect(tooBig.code).toBe('AMOUNT_TOO_LARGE');

      const tooSmall = parseStrictDecimalString('-1000000.01', {
        allowNegative: true,
        minValue: '-1000000',
        maxValue: '1000000',
      });
      expect(tooSmall.ok).toBe(false);
      if (!tooSmall.ok) expect(tooSmall.code).toBe('AMOUNT_TOO_LARGE');

      const over64 = parseStrictDecimalString('9'.repeat(65));
      expect(over64.ok).toBe(false);
      if (!over64.ok) expect(over64.code).toBe('AMOUNT_TOO_LARGE');
    });

    it('rejects -0 and -0.00 even when allowNegative and allowZero are both true', () => {
      for (const negZero of ['-0', '-0.00', '-0.0']) {
        const res = parseStrictDecimalString(negZero, {
          allowNegative: true,
          allowZero: true,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe('AMOUNT_INVALID');
      }
    });
  });

  describe('BigInt cent arithmetic (no float drift)', () => {
    it('0.1 + 0.2 === 0.30', () => {
      const sum = addCents(
        parseDecimalToCentsBigInt('0.1'),
        parseDecimalToCentsBigInt('0.2'),
      );
      expect(centsBigIntToString(sum, 2)).toBe('0.30');
    });

    it('19.99 * 100 === 1999.00', () => {
      const prod = mulCentsInt(parseDecimalToCentsBigInt('19.99'), 100);
      expect(centsBigIntToString(prod, 2)).toBe('1999.00');
    });

    it('1.005 at 3dp is exact 1005n and rejected at 2dp', () => {
      expect(parseDecimalToCentsBigInt('1.005', 3)).toBe(1005n);
      expect(() => parseDecimalToCentsBigInt('1.005', 2)).toThrow(
        'AMOUNT_TOO_MANY_DECIMALS',
      );
    });

    it('subCents and negative formatting', () => {
      const diff = subCents(
        parseDecimalToCentsBigInt('10.00'),
        parseDecimalToCentsBigInt('10.05'),
      );
      expect(centsBigIntToString(diff, 2)).toBe('-0.05');
      expect(centsBigIntToString(1234n, 0)).toBe('1234');
    });
  });
});
