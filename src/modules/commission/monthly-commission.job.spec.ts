import {
  LOYALTY_BONUS_TWD,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { MonthlyCommissionJob } from './monthly-commission.job';

describe('MonthlyCommissionJob', () => {
  const orders = {
    createQueryBuilder: jest.fn(),
    find: jest.fn(),
  };
  const users = {
    find: jest.fn(),
  };
  const closure = {
    find: jest.fn(),
  };
  const snapshots = {
    find: jest.fn(),
    save: jest.fn(),
    create: jest.fn((data: unknown) => data),
  };
  const ledger = {
    createQueryBuilder: jest.fn(),
    find: jest.fn(),
  };
  const batches = {
    findOne: jest.fn(),
    save: jest.fn(async (x: unknown) => x),
    create: jest.fn((data: unknown) => data),
  };
  const usersService = {
    findById: jest.fn(),
    updateConsecutiveQualifyingMonths: jest.fn(),
    updateLoyaltyProgress: jest.fn(),
  };
  const commissions = {
    creditIdempotent: jest.fn(),
  };
  const rankConfig = {
    getRateTable: jest.fn().mockResolvedValue(new Map()),
    list: jest.fn().mockResolvedValue([]),
    getGlobalFundTiers: jest.fn().mockResolvedValue([5, 6, 7, 8, 9, 10]),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };

  let job: MonthlyCommissionJob;

  beforeEach(() => {
    jest.clearAllMocks();
    job = new MonthlyCommissionJob(
      orders as never,
      users as never,
      closure as never,
      snapshots as never,
      ledger as never,
      batches as never,
      usersService as never,
      commissions as never,
      rankConfig as never,
      audit as never,
      notify as never,
    );
  });

  describe('payLoyalty', () => {
    it('requires single order >= threshold not SUM', async () => {
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '2500.00', downlinePv: '0.00' },
      ]);
      usersService.findById.mockResolvedValue({
        id: 'u1',
        mlmRank: 3,
        consecutiveQualifyingMonths: 0,
        lastLoyaltyQualifiedMonth: null,
      });
      const qb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          { id: 'o1', subtotal: '500' },
          { id: 'o2', subtotal: '500' },
          { id: 'o3', subtotal: '500' },
          { id: 'o4', subtotal: '500' },
          { id: 'o5', subtotal: '500' },
        ]),
      };
      orders.createQueryBuilder.mockReturnValue({
        where: qb.where,
        andWhere: qb.andWhere,
        getMany: qb.getMany,
      });

      await job.payLoyalty('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(usersService.updateLoyaltyProgress).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({ consecutiveQualifyingMonths: 0 }),
      );
    });

    it('is idempotent for same yearMonth', async () => {
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '3000.00', downlinePv: '0.00' },
      ]);
      usersService.findById.mockResolvedValue({
        id: 'u1',
        mlmRank: 3,
        consecutiveQualifyingMonths: 5,
        lastLoyaltyQualifiedMonth: '2026-06',
      });

      await job.payLoyalty('2026-06');
      expect(usersService.updateLoyaltyProgress).not.toHaveBeenCalled();
    });
  });
});
