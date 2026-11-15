import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ApproveRmaDto, StaffApproveRmaDto } from './review-rma.dto';

/** R3: refundAmount is staff only, also in the request schema (same pipe options as http-setup). */
describe('RMA approve DTOs', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const run = (type: new () => object, body: object) =>
    pipe.transform(body, { type: 'body', metatype: type });

  it('the seller DTO rejects refundAmount as a non-whitelisted property', async () => {
    await expect(run(ApproveRmaDto, { note: 'ok', refundAmount: '10.00' })).rejects.toBeDefined();
    await expect(run(ApproveRmaDto, { note: 'ok' })).resolves.toEqual({ note: 'ok' });
  });

  it('the staff DTO accepts a 2-decimal amount (string or number) and rejects bad ones', async () => {
    await expect(run(StaffApproveRmaDto, { refundAmount: '10.5' })).resolves.toMatchObject({ refundAmount: '10.5' });
    await expect(run(StaffApproveRmaDto, { refundAmount: 10.5 })).resolves.toMatchObject({ refundAmount: '10.5' });
    for (const bad of ['10.555', '-1', 'abc', '1e3', '']) {
      await expect(run(StaffApproveRmaDto, { refundAmount: bad })).rejects.toBeDefined();
    }
  });
});
