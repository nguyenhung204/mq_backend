import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { UpdateBankInfoDto } from './update-bank-info.dto';
import { UpdatePaymentQrDto } from './update-payment-qr.dto';

// Same options as main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const run = (type: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype: type } as ArgumentMetadata);

const bank = {
  bankName: 'Vietcombank',
  accountNumber: '0011004012345',
  accountName: 'NGUYEN VAN A',
};

describe.each([
  ['UpdatePaymentQrDto', UpdatePaymentQrDto, (pin: unknown) => ({ pin })],
  [
    'UpdateBankInfoDto',
    UpdateBankInfoDto,
    (pin: unknown) => ({ ...bank, pin }),
  ],
])('%s PIN validation (Q23-Q27)', (_n, Dto, build) => {
  it.each(['123456', '000000', '999999'])('accepts %s', async (pin) => {
    await expect(run(Dto, build(pin))).resolves.toBeDefined();
  });

  it.each([
    ['5 digits', '12345'],
    ['7 digits', '1234567'],
    ['empty', ''],
    ['leading space', ' 123456'],
    ['trailing space', '123456 '],
    ['trailing newline', '123456\n'],
    ['embedded newline', '123\n456'],
    ['letters', '12345a'],
    ['arabic-indic digits', '١٢٣٤٥٦'],
    ['fullwidth digits', '１２３４５６'],
    ['number type', 123456],
    ['array', ['123456']],
    ['null', null],
    ['boolean', true],
  ])('rejects %s', async (_l, pin) => {
    await expect(run(Dto, build(pin))).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a missing pin and unknown extra fields', async () => {
    const base = build('123456') as Record<string, unknown>;
    const { pin: _pin, ...withoutPin } = base;
    await expect(run(Dto, withoutPin)).rejects.toMatchObject({ status: 400 });
    await expect(run(Dto, { ...base, role: 'ADMIN' })).rejects.toMatchObject({
      status: 400,
    });
  });
});
