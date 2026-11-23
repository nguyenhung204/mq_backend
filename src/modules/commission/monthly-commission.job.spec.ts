import { CommissionType } from '../../common/constants/commission.constants';
import { BatchAlreadyRunningException } from '../../common/errors/domain.exceptions';
import { MonthlyCommissionJob } from './monthly-commission.job';

describe('MonthlyCommissionJob', () => {
  const orders = { createQueryBuilder: jest.fn(), find: jest.fn() };
  const users = { find: jest.fn(), update: jest.fn() };
  const closure = { find: jest.fn() };
  const snapshots = { find: jest.fn(), save: jest.fn(), create: jest.fn() };
  const ledger = { createQueryBuilder: jest.fn(), find: jest.fn() };
  const batches = { findOne: jest.fn(), save: jest.fn(), create: jest.fn() };
  const commissions = { creditIdempotent: jest.fn() };
  const rankConfig = { getRateTable: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };

  let job: MonthlyCommissionJob;

  beforeEach(() => {
    for (const group of [
      orders,
      users,
      closure,
      snapshots,
      ledger,
      batches,
      commissions,
      rankConfig,
      audit,
      notify,
    ]) {
      for (const fn of Object.values(group)) (fn as jest.Mock).mockReset();
    }
    snapshots.create.mockImplementation((data: unknown) => data);
    batches.create.mockImplementation((data: unknown) => data);
    batches.save.mockImplementation(async (x: unknown) => x);
    rankConfig.getRateTable.mockResolvedValue(new Map());
    job = new MonthlyCommissionJob(
      orders as never,
      users as never,
      closure as never,
      snapshots as never,
      ledger as never,
      batches as never,
      commissions as never,
      rankConfig as never,
      audit as never,
      notify as never,
    );
  });

  it('a batch left RUNNING is a 409 BATCH_ALREADY_RUNNING (not a bare Error), nothing is saved or paid', async () => {
    batches.findOne.mockResolvedValue({ id: 'b1', status: 'RUNNING' });
    const err = await job.runForMonth('2026-06').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(BatchAlreadyRunningException);
    expect(err).toMatchObject({ code: 'BATCH_ALREADY_RUNNING' });
    expect((err as BatchAlreadyRunningException).getStatus()).toBe(409);
    expect(((err as BatchAlreadyRunningException).getResponse() as { error: { message: string } }).error.message).toContain('2026-06');
    expect(batches.save).not.toHaveBeenCalled();
    expect(commissions.creditIdempotent).not.toHaveBeenCalled();
  });

  describe('R1: 全勤獎 (LOYALTY) removed', () => {
    it('has no payLoyalty step any more', () => {
      expect((job as unknown as Record<string, unknown>).payLoyalty).toBeUndefined();
    });

    it('a month with a 2,500 TWD single order completes and credits no LOYALTY and does not touch user streak columns', async () => {
      batches.findOne.mockResolvedValue(null);
      const qb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest
          .fn()
          .mockResolvedValue([{ id: 'o1', buyerId: 'u1', subtotal: '2500.00' }]),
      };
      orders.createQueryBuilder.mockReturnValue(qb);
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 3, referrerId: null, consecutiveQualifyingMonths: 11 },
      ]);
      closure.find.mockResolvedValue([]);
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '2500.00' },
      ]);

      const res = await job.runForMonth('2026-06');

      expect(res.status).toBe('COMPLETED');
      const types = commissions.creditIdempotent.mock.calls.map(
        (c) => (c[0] as { type: CommissionType }).type,
      );
      expect(types).not.toContain(CommissionType.LOYALTY);
      expect(users.update).not.toHaveBeenCalled();
      expect(snapshots.save).toHaveBeenCalledTimes(1);
    });
  });
});
