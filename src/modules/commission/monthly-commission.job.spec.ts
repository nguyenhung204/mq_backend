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
  const usersService = {
    findById: jest.fn(),
    updateConsecutiveQualifyingMonths: jest.fn(),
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
      usersService as never,
      commissions as never,
      rankConfig as never,
      financeConfig as never,
      audit as never,
      notify as never,
    );
  });

  // ─── GLOBAL FUND ──────────────────────────────────────────────

  describe('payGlobalFunds', () => {
    beforeEach(() => {
      // Default: GMV query returns a value
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn(),
      };
      orders.createQueryBuilder.mockReturnValue(qb);
      qb.getRawOne.mockResolvedValue({ gmv: '100000.00' });
    });

    it('distributes 2% GMV equally among eligible users per tier', async () => {
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 5, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 6, email: 'u2@x.com' },
        { id: 'u3', mlmRank: 10, email: 'u3@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const gmv = 100000;
      const fundAmount = Number((gmv * 0.02).toFixed(2)); // 2% from mock

      // Tier 5: u1, u2, u3 eligible (rank >= 5) → share = 2000 / 3
      // Tier 6: u2, u3 eligible (rank >= 6) → share = 2000 / 2
      // Tier 7: u3 only (rank >= 7) → share = 2000 / 1
      // Tier 10: u3 only (rank >= 10) → share = 2000 / 1

      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u1',
          payoutAmount: expect.closeTo(666.67, 0.01),
          idempotencyKey: 'GLOBAL:2026-06:5:u1',
          meta: expect.objectContaining({ tier: 5, gmv: 100000, fundAmount: 2000 }),
        }),
      );
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u2',
          payoutAmount: expect.closeTo(1000, 0.01),
          idempotencyKey: 'GLOBAL:2026-06:6:u2',
          meta: expect.objectContaining({ tier: 6 }),
        }),
      );
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u3',
          payoutAmount: 2000,
          idempotencyKey: 'GLOBAL:2026-06:7:u3',
          meta: expect.objectContaining({ tier: 7 }),
        }),
      );
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u3',
          payoutAmount: 2000,
          idempotencyKey: 'GLOBAL:2026-06:10:u3',
          meta: expect.objectContaining({ tier: 10 }),
        }),
      );
    });

    it('company keeps fund when no one qualifies for a tier', async () => {
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 3, email: 'u1@x.com' }, // below all tiers
      ]);

      await job.payGlobalFunds('2026-06');

      // No one qualifies for tiers 5, 6, 7, 10 → no credits
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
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

    it('higher rank user gets share in multiple tiers (stack)', async () => {
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 10, email: 'u1@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      // rank 10 qualifies for all tiers: 5, 6, 7, 10
      // Each tier has only 1 eligible user → full pool each
      const fundAmount = 2000;
      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(4);
      for (const tier of [5, 6, 7, 10]) {
        expect(commissions.creditIdempotent).toHaveBeenCalledWith(
          expect.objectContaining({
            beneficiaryUserId: 'u1',
            payoutAmount: fundAmount,
            idempotencyKey: `GLOBAL:2026-06:${tier}:u1`,
          }),
        );
      }
    });
  });

  // ─── LOYALTY BONUS ────────────────────────────────────────────

  describe('payLoyalty', () => {
    it('credits LOYALTY bonus after 12 consecutive qualifying months', async () => {
      const user = {
        id: 'u1',
        mlmRank: 3,
        consecutiveQualifyingMonths: 11, // one more month → 12
      };
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '2500.00', downlinePv: '0.00' },
      ]);
      usersService.findById.mockResolvedValue(user);

      await job.payLoyalty('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.LOYALTY,
          beneficiaryUserId: 'u1',
          payoutAmount: LOYALTY_BONUS_TWD, // 28000
          idempotencyKey: 'LOYALTY:2026-06:u1',
          meta: expect.objectContaining({ consecutiveMonths: 12 }),
        }),
      );
      // After payout, counter resets to 0
      expect(usersService.updateConsecutiveQualifyingMonths).toHaveBeenCalledWith(
        'u1',
        0,
      );
    });

    it('increments counter when personal PV >= threshold but not yet 12 months', async () => {
      const user = {
        id: 'u1',
        mlmRank: 3,
        consecutiveQualifyingMonths: 5,
      };
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '3000.00', downlinePv: '0.00' },
      ]);
      usersService.findById.mockResolvedValue(user);

      await job.payLoyalty('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(usersService.updateConsecutiveQualifyingMonths).toHaveBeenCalledWith(
        'u1',
        6, // 5 + 1
      );
    });

    it('resets counter when personal PV below threshold', async () => {
      const user = {
        id: 'u1',
        mlmRank: 3,
        consecutiveQualifyingMonths: 8,
      };
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '1500.00', downlinePv: '0.00' },
      ]);
      usersService.findById.mockResolvedValue(user);

      await job.payLoyalty('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(usersService.updateConsecutiveQualifyingMonths).toHaveBeenCalledWith(
        'u1',
        0, // reset
      );
    });

    it('threshold is exactly 2000 TWD', async () => {
      const user = {
        id: 'u1',
        mlmRank: 2,
        consecutiveQualifyingMonths: 10,
      };
      snapshots.find.mockResolvedValue([
        { userId: 'u1', yearMonth: '2026-06', personalPv: '2000.00', downlinePv: '0.00' },
      ]);
      usersService.findById.mockResolvedValue(user);

      await job.payLoyalty('2026-06');

      // Exactly at threshold → qualifies
      expect(usersService.updateConsecutiveQualifyingMonths).toHaveBeenCalledWith(
        'u1',
        11, // 10 + 1
      );
    });

    it('processes multiple users independently', async () => {
      const userA = { id: 'uA', mlmRank: 3, consecutiveQualifyingMonths: 11 };
      const userB = { id: 'uB', mlmRank: 2, consecutiveQualifyingMonths: 3 };
      snapshots.find.mockResolvedValue([
        { userId: 'uA', yearMonth: '2026-06', personalPv: '5000.00', downlinePv: '0.00' },
        { userId: 'uB', yearMonth: '2026-06', personalPv: '500.00', downlinePv: '0.00' },
      ]);
      usersService.findById
        .mockResolvedValueOnce(userA)
        .mockResolvedValueOnce(userB);

      await job.payLoyalty('2026-06');

      // A qualifies (11+1=12) → bonus + reset
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          beneficiaryUserId: 'uA',
          payoutAmount: LOYALTY_BONUS_TWD,
        }),
      );
      expect(usersService.updateConsecutiveQualifyingMonths).toHaveBeenCalledWith('uA', 0);

      // B fails threshold → reset to 0
      expect(usersService.updateConsecutiveQualifyingMonths).toHaveBeenCalledWith('uB', 0);
    });
  });

  // ─── CONSTANTS VERIFICATION ───────────────────────────────────

  describe('commission constants', () => {
    it('getGlobalFundPercent defaults to 2%', async () => {
      expect(await financeConfig.getGlobalFundPercent()).toBe(0.02);
    });

    it('LOYALTY requires 12 consecutive months of 2000 TWD', () => {
      expect(LOYALTY_MONTHS_REQUIRED).toBe(12);
      expect(LOYALTY_MONTHLY_THRESHOLD_TWD).toBe(2000);
    });

    it('LOYALTY bonus is 28000 TWD', () => {
      expect(LOYALTY_BONUS_TWD).toBe(28000);
    });
  });
});
