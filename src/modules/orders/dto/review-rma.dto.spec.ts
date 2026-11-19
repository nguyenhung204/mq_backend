import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ApproveRmaDto } from './review-rma.dto';

/** C1-3: the approve body (seller and admin routes) takes an optional 2-decimal refundAmount. */
describe('RMA approve DTO', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const run = (type: new () => object, body: object) =>
    pipe.transform(body, { type: 'body', metatype: type });

  it('accepts a 2-decimal amount (string or number) on the shared approve DTO', async () => {
    await expect(run(ApproveRmaDto, { note: 'ok' })).resolves.toEqual({ note: 'ok' });
    await expect(run(ApproveRmaDto, { refundAmount: '10.5' })).resolves.toMatchObject({ refundAmount: '10.5' });
    await expect(run(ApproveRmaDto, { refundAmount: 10.5 })).resolves.toMatchObject({ refundAmount: '10.5' });
  });

  it('rejects malformed amounts and unknown fields', async () => {
    for (const bad of ['10.555', '-1', 'abc', '1e3', '']) {
      await expect(run(ApproveRmaDto, { refundAmount: bad })).rejects.toBeDefined();
    }
    await expect(run(ApproveRmaDto, { amount: '1.00' })).rejects.toBeDefined();
  });
});
