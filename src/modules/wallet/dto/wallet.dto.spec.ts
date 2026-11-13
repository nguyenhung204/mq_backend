import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { WithdrawDto } from './wallet.dto';

const bank = { bankName: 'VCB', accountNumber: '123456789', accountName: 'A B' };
const errs = async (body: object) =>
  (await validate(plainToInstance(WithdrawDto, body), { whitelist: true, forbidNonWhitelisted: true })).map(
    (e) => e.property,
  );

describe('WithdrawDto.bankInfo (F7)', () => {
  it('accepts a plain object', async () => {
    expect(await errs({ amount: 5, pin: '123456', bankInfo: bank })).toEqual([]);
  });
  it('rejects an array (it would be encrypted and stored)', async () => {
    expect(await errs({ amount: 5, pin: '123456', bankInfo: [bank] })).toContain('bankInfo');
  });
  it('rejects scalars and null', async () => {
    for (const bankInfo of ['x', 5, null]) {
      expect(await errs({ amount: 5, pin: '123456', bankInfo })).toContain('bankInfo');
    }
  });
});
