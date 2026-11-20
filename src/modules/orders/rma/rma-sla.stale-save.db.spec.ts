import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { RmaStatus } from '../../../common/constants/rma-status';
import {
  dropScratchDb,
  openScratchDb,
} from '../../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../../database/migrations/1724800000000-RefundCases';
import { Shop } from '../../shops/entities/shop.entity';
import { User } from '../../users/entities/user.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { RefundCaseEvent } from '../refund-cases/entities/refund-case-event.entity';
import { RefundCase } from '../refund-cases/entities/refund-case.entity';
import { RefundCaseRecorder } from '../refund-cases/refund-case.recorder';
import { RmaRepository } from './rma.repository';
import { RmaSlaJob } from './rma-sla.job';
import { RmaService } from './rma.service';

/**
 * Review round 2 B1: the SLA job loads a batch, then escalates row by row. A row that is completed (or
 * otherwise moved) in between must NOT be written back with its stale status.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)(
  'RmaSlaJob: stale batch rows (real DB)',
  () => {
    jest.setTimeout(120000);
    let ds: DataSource;
    let repo: RmaRepository;
    let service: RmaService;
    let job: RmaSlaJob;
    const U = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
    const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
    let seq = 0;

    beforeAll(async () => {
      ds = await openScratchDb('t_sla_stale', {
        entities: [User, Shop, Order, RmaRequest, RefundCase, RefundCaseEvent],
        synchronize: true,
      });
      const qr = ds.createQueryRunner();
      await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
      await qr.query('DROP TABLE IF EXISTS "refund_cases"');
      await new RefundCases1724800000000().up(qr);
      await qr.release();
      repo = new RmaRepository(ds.getRepository(RmaRequest));
      const recorder = new RefundCaseRecorder(
        audit as never,
        {
          toShopOwner: jest.fn(),
          toUser: jest.fn(),
          dispatch: jest.fn(),
        } as never,
      );
      const orderRepo = {
        findById: async (id: string) =>
          ds.getRepository(Order).findOneBy({ id }),
      };
      service = new RmaService(
        ds,
        repo,
        orderRepo as never,
        { insert: jest.fn() } as never,
        {} as never,
        {} as never,
        {} as never,
        {
          dispatch: jest.fn(),
          toUser: jest.fn(),
          toShopOwner: jest.fn(),
        } as never,
        {} as never,
        audit as never,
        {} as never,
        { emit: jest.fn() } as never,
        {} as never,
        recorder,
      );
      job = new RmaSlaJob(repo, service, logger as never);
    });
    afterAll(async () => {
      await dropScratchDb(ds, 't_sla_stale');
    });
    beforeEach(() => jest.clearAllMocks());

    async function stale(status: RmaStatus) {
      seq += 1;
      const oid = U(100 + seq);
      await ds.getRepository(Order).insert({
        id: oid,
        code: `SLA${seq}`,
        buyerId: U(1),
        shopId: U(3),
        status: 'REFUND_APPROVED',
        subtotal: '10.00',
        shippingFee: '0.00',
        total: '10.00',
        currency: 'TWD',
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        shippingAddress: { fullName: 'a' },
      } as never);
      const id = U(500 + seq);
      await ds.query(
        `INSERT INTO rma_requests (id, order_id, buyer_id, shop_id, status, reason, bank_info, status_changed_at) VALUES ($1,$2,$3,$4,$5,'r','{"bankName":"b","accountNumber":"1","accountName":"a"}', now() - interval '30 days')`,
        [id, oid, U(1), U(3), status],
      );
      return id;
    }
    const row = async (id: string) =>
      (
        await ds.query(
          'SELECT status, escalated_at FROM rma_requests WHERE id = $1',
          [id],
        )
      )[0];

    it.each([
      [RmaStatus.REFUND_SENT, RmaStatus.COMPLETED],
      [RmaStatus.REFUND_PENDING, RmaStatus.REFUND_SENT],
    ])(
      'a %s row that became %s while the batch was running keeps its new status and is not escalated',
      async (from, to) => {
        const a = await stale(from);
        const b = await stale(from);
        const real = service.escalateStale.bind(service);
        let first = true;
        jest
          .spyOn(service, 'escalateStale')
          .mockImplementation(async (rma, reason) => {
            if (first) {
              first = false;
              // the batch is busy with the first row: the second one moves on in the database
              const other = rma.id === a ? b : a;
              await ds.query(
                `UPDATE rma_requests SET status = $2, status_changed_at = now() WHERE id = $1`,
                [other, to],
              );
            }
            return real(rma, reason);
          });
        await job.run();
        const [ra, rb] = [await row(a), await row(b)];
        const moved = [ra, rb].filter((r) => r.status === to);
        const escalated = [ra, rb].filter((r) => r.status === from);
        expect(moved).toHaveLength(1);
        expect(moved[0].escalated_at).toBeNull(); // not written back, not escalated
        expect(escalated).toHaveLength(1);
        expect(escalated[0].escalated_at).not.toBeNull();
        jest.restoreAllMocks();
      },
    );

    it('an unmoved stale row is escalated exactly once', async () => {
      const a = await stale(RmaStatus.REFUND_SENT);
      await job.run();
      await job.run();
      expect((await row(a)).escalated_at).not.toBeNull();
      expect(
        audit.info.mock.calls.filter(
          (c) =>
            (c[0] as { action: string; resourceId: string }).action ===
              'rma.escalate' &&
            (c[0] as { resourceId: string }).resourceId === a,
        ),
      ).toHaveLength(1);

      it('a row escalated by someone else after the batch was loaded keeps the first escalation time (guarded UPDATE, no overwrite)', async () => {
        const a = await stale(RmaStatus.REFUND_SENT);
        const loaded = (
          await repo.findStaleForSla({
            statuses: [RmaStatus.REFUND_SENT],
            before: new Date(),
            limit: 100,
          })
        ).find((r) => r.id === a)!;
        await ds.query(
          `UPDATE rma_requests SET escalated_at = '2020-01-01T00:00:00Z' WHERE id = $1`,
          [a],
        );
        await service.escalateStale(loaded, 'late');
        expect(new Date((await row(a)).escalated_at).toISOString()).toBe(
          '2020-01-01T00:00:00.000Z',
        );
        expect(
          audit.info.mock.calls.some(
            (c) => (c[0] as { action: string }).action === 'rma.escalate',
          ),
        ).toBe(false);
      });
    });
  },
);
