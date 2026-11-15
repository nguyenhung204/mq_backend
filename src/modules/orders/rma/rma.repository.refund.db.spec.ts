import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { RmaRequest } from '../entities/rma-request.entity';
import { RmaRepository } from './rma.repository';

/** R3: the running total of completed refunds of an order, exact in cents, on real Postgres. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('RmaRepository.sumCompletedRefundCents (R3)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let repo: RmaRepository;
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  beforeAll(async () => {
    ds = await openScratchDb('t_rma_refund', { entities: [RmaRequest], synchronize: true });
    repo = new RmaRepository(ds.getRepository(RmaRequest));
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_rma_refund');
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM rma_requests');
  });

  const add = async (n: number, orderId: string, status: string, amount: string | null) => {
    await ds.getRepository(RmaRequest).insert({
      id: U(n), orderId, buyerId: U(1), shopId: U(2), status, reason: 'r',
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: amount,
    } as never);
    return U(n);
  };

  it('sums only COMPLETED refunds of that order, in exact cents, excluding the RMA being decided', async () => {
    await add(10, U(100), 'COMPLETED', '0.10');
    await add(11, U(100), 'COMPLETED', '0.20');
    await add(12, U(100), 'CLOSED', '500.00');
    await add(13, U(100), 'REJECTED', '500.00');
    await add(14, U(100), 'REFUND_SENT', '500.00');
    await add(15, U(100), 'COMPLETED', null);
    await add(16, U(200), 'COMPLETED', '999.99');
    const self = await add(17, U(100), 'COMPLETED', '1234.56');
    expect(await repo.sumCompletedRefundCents(U(100), U(99))).toBe(123_456 + 30);
    expect(await repo.sumCompletedRefundCents(U(100), self)).toBe(30); // 0.1 + 0.2 is exactly 0.30
    expect(await repo.sumCompletedRefundCents(U(300), self)).toBe(0);
  });
});
