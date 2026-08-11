import {
  CommissionType,
  LOYALTY_BONUS_TWD,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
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
  const globalSettlements = {
    findOne: jest.fn().mockResolvedValue(null),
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
  const financeConfig = {
    getGlobalFundPercent: jest.fn().mockResolvedValue(0.02),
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
    globalSettlements.findOne.mockResolvedValue(null);
    job = new MonthlyCommissionJob(
      orders as never,
      users as never,
      closure as never,
      snapshots as never,
      ledger as never,
      batches as never,
      globalSettlements as never,
      usersService as never,
      commissions as never,
      rankConfig as never,
      financeConfig as never,
      audit as never,
      notify as never,
    );
  });

  describe('payGlobalFunds', () => {
    beforeEach(() => {
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn(),
      };
      orders.createQueryBuilder.mockReturnValue(qb);
      qb.getRawOne.mockResolvedValue({ gmv: '100000.00' });
    });

    it('distributes 2% GMV equally among eligible users per tier (6 tiers)', async () => {
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 5, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 6, email: 'u2@x.com' },
        { id: 'u3', mlmRank: 10, email: 'u3@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u1',
          idempotencyKey: 'GLOBAL:2026-06:5:u1',
        }),
      );
      expect(rankConfig.getGlobalFundTiers).toHaveBeenCalled();
      // COMPANY_KEPT / PAID settlement rows written
      expect(globalSettlements.save).toHaveBeenCalled();
    });

    it('company keeps fund when no one qualifies for a tier', async () => {
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 3, email: 'u1@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'COMPANY_KEPT' }),
      );
    });

    it('does nothing when GMV is zero', async () => {
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ gmv: '0' }),
      };
      orders.createQueryBuilder.mockReturnValue(qb);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 10, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    });

    it('higher rank user stacks multiple tiers', async () => {
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 10, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(6);
      for (const tier of [5, 6, 7, 8, 9, 10]) {
        expect(commissions.creditIdempotent).toHaveBeenCalledWith(
          expect.objectContaining({
            beneficiaryUserId: 'u1',
            payoutAmount: 2000,
            idempotencyKey: `GLOBAL:2026-06:${tier}:u1`,
          }),
        );
      }
    });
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
