import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IsOptional } from 'class-validator';
import { IsMoneyString, IsStrictInt } from './money.validators';

class TestMoneyDto {
  @IsMoneyString()
  positiveMoney: string | number;

  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
  })
  nonNegMoney?: string | number;

  @IsOptional()
  @IsMoneyString({
    allowZero: false,
    allowNegative: true,
    maxDecimals: 2,
    minValue: '-1000000',
    maxValue: '1000000',
  })
  signedAdjust?: string | number;

  @IsOptional()
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 8,
    maxValue: '100',
  })
  fxRate?: string | number;

  @IsOptional()
  @IsStrictInt({ min: 1, max: 1_000_000 })
  qty?: number;
}

async function validateDto(payload: Record<string, unknown>) {
  const dto = plainToInstance(TestMoneyDto, payload);
  return validate(dto, { whitelist: true, forbidNonWhitelisted: true });
}

function errorMessages(errors: Awaited<ReturnType<typeof validateDto>>) {
  return errors.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('money.validators', () => {
  it('accepts valid canonical money strings and finite JSON numbers', async () => {
    const errors = await validateDto({
      positiveMoney: '19.99',
      nonNegMoney: 0,
      signedAdjust: '-250.50',
      fxRate: '0.12345678',
      qty: 1000000,
    });
    expect(errors).toHaveLength(0);
  });

  it('does NOT coerce "" or null or boolean to 0 on nonNegMoney / qty', async () => {
    const nullRequired = await validateDto({ positiveMoney: null });
    expect(nullRequired.length).toBeGreaterThan(0);
    expect(errorMessages(nullRequired).join(' ')).toContain('AMOUNT_INVALID');

    for (const bad of ['', true, false, [], {}]) {
      const errs1 = await validateDto({ positiveMoney: '1.00', nonNegMoney: bad });
      expect(errs1.length).toBeGreaterThan(0);
      expect(errorMessages(errs1).join(' ')).toContain('AMOUNT_INVALID');

      const errs2 = await validateDto({ positiveMoney: '1.00', qty: bad });
      expect(errs2.length).toBeGreaterThan(0);
      expect(errorMessages(errs2).join(' ')).toContain('AMOUNT_INVALID');
    }
  });

  it.each([
    ['""', '', 'AMOUNT_INVALID'],
    ['"1e5"', '1e5', 'AMOUNT_INVALID'],
    ['"+5"', '+5', 'AMOUNT_INVALID'],
    ['".5"', '.5', 'AMOUNT_INVALID'],
    ['"5."', '5.', 'AMOUNT_INVALID'],
    ['"1,000"', '1,000', 'AMOUNT_INVALID'],
    ['NaN', NaN, 'AMOUNT_INVALID'],
    ['Infinity', Infinity, 'AMOUNT_INVALID'],
    ['0', '0', 'AMOUNT_NOT_POSITIVE'],
    ['-1', '-1', 'AMOUNT_NOT_POSITIVE'],
    ['0.001', '0.001', 'AMOUNT_TOO_MANY_DECIMALS'],
    ['1.005', '1.005', 'AMOUNT_TOO_MANY_DECIMALS'],
    ['1000000000000.00', '1000000000000.00', 'AMOUNT_TOO_LARGE'],
  ])('positiveMoney rejects %s with %s', async (_label, value, expectedCode) => {
    const errors = await validateDto({ positiveMoney: value });
    expect(errors.length).toBeGreaterThan(0);
    expect(errorMessages(errors).join(' ')).toContain(expectedCode);
  });

  it('signedAdjust rejects 0 and out-of-bounds values', async () => {
    const zeroErr = await validateDto({ positiveMoney: '1', signedAdjust: '0' });
    expect(errorMessages(zeroErr).join(' ')).toContain('AMOUNT_NOT_POSITIVE');

    const overErr = await validateDto({ positiveMoney: '1', signedAdjust: '1000000.01' });
    expect(errorMessages(overErr).join(' ')).toContain('AMOUNT_TOO_LARGE');

    const underErr = await validateDto({ positiveMoney: '1', signedAdjust: '-1000000.01' });
    expect(errorMessages(underErr).join(' ')).toContain('AMOUNT_TOO_LARGE');
  });

  it('fxRate rejects > 8 decimal places', async () => {
    const ok = await validateDto({ positiveMoney: '1', fxRate: '0.12345678' });
    expect(ok).toHaveLength(0);

    const tooMany = await validateDto({ positiveMoney: '1', fxRate: '0.123456789' });
    expect(errorMessages(tooMany).join(' ')).toContain('AMOUNT_TOO_MANY_DECIMALS');
  });

  it('IsStrictInt rejects floats, 0 when min=1, and > max', async () => {
    for (const bad of [1.5, '1.5', 0, -1, 1000001]) {
      const errs = await validateDto({ positiveMoney: '1', qty: bad });
      expect(errs.length).toBeGreaterThan(0);
    }
  });
});
