import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateFxRatesDto } from './update-fx-rates.dto';

const check = async (rates: Record<string, unknown>) =>
  validate(plainToInstance(UpdateFxRatesDto, { rates }));

describe('UpdateFxRatesDto caps (M13)', () => {
  const ok = { MYR: 0.1269, VND: 814.09, SGD: 0.0398, USD: 0.031 };

  it('accepts the current real rates', async () => {
    expect(await check(ok)).toHaveLength(0);
  });

  it.each([
    ['USD', 31],
    ['USD', 1e9],
    ['USD', 0],
    ['USD', -0.031],
    ['MYR', 11],
    ['SGD', 11],
    ['VND', 100001],
    ['USD', '0.123456789'],
    ['MYR', ''],
    ['SGD', '1e-2'],
  ])('rejects %s=%s', async (cur, value) => {
    expect((await check({ ...ok, [cur]: value })).length).toBeGreaterThan(0);
  });
});
