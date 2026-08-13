import {
  CommissionType,
  LOYALTY_BONUS_TWD,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { monthRangeSettlement } from './settlement-time';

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

  // ---------------------------------------------------------------------------
  // payGlobalFunds
  // Thiết kế: 6 QUỸ RIÊNG (R5–R10), mỗi quỹ = GMV × percent (vd 2%).
  // Eligible tier T = tất cả member rank ≥ T; share = fundAmount ÷ eligible.
  // Cấp cao stack nhiều quỹ. Tier trống → COMPANY_KEPT (không redistribute).
  // Tổng chi tối đa = numTiers × fundAmount (vd 6 × 2% = 12% GMV).
  // ---------------------------------------------------------------------------
  function setupGmv(gmvStr: string) {
    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ gmv: gmvStr }),
    };
    orders.createQueryBuilder.mockReturnValue(qb);
  }

  function workbook1BUsers() {
    return [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `r5${i + 1}`,
        mlmRank: 5,
        email: `r5${i + 1}@x.com`,
      })),
      { id: 'r6a', mlmRank: 6, email: 'r6a@x.com' },
      { id: 'r6b', mlmRank: 6, email: 'r6b@x.com' },
      { id: 'r7', mlmRank: 7, email: 'r7@x.com' },
      { id: 'r8', mlmRank: 8, email: 'r8@x.com' },
    ];
  }

  type GlobalCreditCall = [
    {
      beneficiaryUserId: string;
      payoutAmount: number;
      idempotencyKey: string;
    },
  ];

  function totalPaid(calls: GlobalCreditCall[]): number {
    return Number(
      calls.reduce((s, c) => s + c[0].payoutAmount, 0).toFixed(2),
    );
  }

  function userTotal(calls: GlobalCreditCall[], userId: string): number {
    return totalPaid(calls.filter((c) => c[0].beneficiaryUserId === userId));
  }

  function tierPaidTotal(calls: GlobalCreditCall[], tier: number): number {
    return totalPaid(
      calls.filter((c) => c[0].idempotencyKey.includes(`:${tier}:`)),
    );
  }

  describe('payGlobalFunds', () => {
    beforeEach(() => {
      setupGmv('100000.00'); // default GMV for basic tests
      financeConfig.getGlobalFundPercent.mockResolvedValue(0.02);
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
    });

    // =========================================================================
    // SMOKE — GMV=100K → fundAmount=2,000 mỗi quỹ
    // =========================================================================

    it('GMV base = sales_eligible_at in GMT+8 month, exclude REFUNDED (not delivered_at)', async () => {
      users.find.mockResolvedValue([]);
      globalSettlements.findOne.mockResolvedValue({ id: 'skip-payout' });

      await job.payGlobalFunds('2026-06');

      const qb = orders.createQueryBuilder.mock.results[0]?.value as {
        where: jest.Mock;
        andWhere: jest.Mock;
      };
      const { start, end } = monthRangeSettlement('2026-06');
      expect(qb.where).toHaveBeenCalledWith('o.sales_eligible_at IS NOT NULL');
      expect(qb.andWhere).toHaveBeenCalledWith('o.status != :refunded', {
        refunded: OrderStatus.REFUNDED,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at >= :start', {
        start,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at < :end', {
        end,
      });
    });

    it('GBL-SMOKE: creditIdempotent gọi với type GLOBAL và idempotency key đúng', async () => {
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 5, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 6, email: 'u2@x.com' },
        { id: 'u3', mlmRank: 10, email: 'u3@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      expect(rankConfig.getGlobalFundTiers).toHaveBeenCalled();
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u1',
          idempotencyKey: 'GLOBAL:2026-06:5:u1',
        }),
      );
      expect(globalSettlements.save).toHaveBeenCalled();
    });

    it('GBL-ZERO-GMV: GMV = 0 → không phân phối', async () => {
      setupGmv('0');
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 10, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    });

    it('GBL-COMPANY-KEPT: không ai đủ ĐK tier → COMPANY_KEPT', async () => {
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 3, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'COMPANY_KEPT' }),
      );
    });

    // =========================================================================
    // CONF-35: Quỹ R5 — chia cho TẤT CẢ rank ≥ R5 (4+2+1+1=8 người)
    // GMV=1B → fundAmount=20M; 20M÷8=2,500,000/người
    // =========================================================================
    it('CONF-35: quỹ R5 — 8 người ≥R5 (4R5+2R6+1R7+1R8) → 2,500,000/người', async () => {
      setupGmv('1000000000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue([
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `r5${i + 1}`,
          mlmRank: 5,
          email: `r5${i + 1}@x.com`,
        })),
        { id: 'r6a', mlmRank: 6, email: 'r6a@x.com' },
        { id: 'r6b', mlmRank: 6, email: 'r6b@x.com' },
        { id: 'r7', mlmRank: 7, email: 'r7@x.com' },
        { id: 'r8', mlmRank: 8, email: 'r8@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(8);
      const calls = commissions.creditIdempotent.mock.calls.map(
        (c: [{ payoutAmount: number }]) => c[0].payoutAmount,
      );
      expect(calls[0]).toBe(2_500_000);
      expect(Number(calls.reduce((s: number, v: number) => s + v, 0).toFixed(2))).toBe(
        20_000_000,
      );
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'PAID', tier: 5, eligibleCount: 8 }),
      );
    });

    // =========================================================================
    // CONF-36: Tier 6 duy nhất, 4 người R≥6
    // GMV=1B → totalFund=20M, 1 tier → tierPool=20M / 4 = 5,000,000/người
    // =========================================================================
    it('CONF-36: tier 6 (sole tier), 4 người R≥6 → 5,000,000 TWD/người; tổng=20M', async () => {
      setupGmv('1000000000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([6]); // 1 tier
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 6, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 7, email: 'u2@x.com' },
        { id: 'u3', mlmRank: 8, email: 'u3@x.com' },
        { id: 'u4', mlmRank: 10, email: 'u4@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(4);
      const calls = commissions.creditIdempotent.mock.calls.map(
        (c: [{ payoutAmount: number }]) => c[0].payoutAmount,
      );
      expect(calls[0]).toBe(5_000_000);
      expect(Number(calls.reduce((s: number, v: number) => s + v, 0).toFixed(2))).toBe(
        20_000_000,
      );
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'PAID', tier: 6, eligibleCount: 4 }),
      );
    });

    // =========================================================================
    // CONF-37: R7 (Hoàng quan) stack 3 quỹ — khớp workbook 17.5 triệu
    // R5: 8 người → 2.5M | R6: 4 người → 5M | R7: 2 người (R7+R8) → 10M
    // R7 tổng = 2.5 + 5 + 10 = 17,500,000
    // =========================================================================
    it('CONF-37: R7 stack quỹ R5+R6+R7 → tổng 17,500,000 TWD (workbook)', async () => {
      setupGmv('1000000000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
      users.find.mockResolvedValue([
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `r5${i + 1}`,
          mlmRank: 5,
          email: `r5${i + 1}@x.com`,
        })),
        { id: 'r6a', mlmRank: 6, email: 'r6a@x.com' },
        { id: 'r6b', mlmRank: 6, email: 'r6b@x.com' },
        { id: 'r7', mlmRank: 7, email: 'r7@x.com' },
        { id: 'r8', mlmRank: 8, email: 'r8@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const r7Credits = (commissions.creditIdempotent.mock.calls as [
        { beneficiaryUserId: string; payoutAmount: number; idempotencyKey: string },
      ][]).filter((c) => c[0].beneficiaryUserId === 'r7');

      expect(r7Credits).toHaveLength(3);
      const r7Keys = r7Credits.map((c) => c[0].idempotencyKey).sort();
      expect(r7Keys).toEqual([
        'GLOBAL:2026-06:5:r7',
        'GLOBAL:2026-06:6:r7',
        'GLOBAL:2026-06:7:r7',
      ].sort());

      const r7Total = r7Credits.reduce((s, c) => s + c[0].payoutAmount, 0);
      expect(r7Total).toBe(17_500_000);

      // R9, R10 không ai → COMPANY_KEPT
      const keptTiers = (globalSettlements.save.mock.calls as [{ status: string; tier: number }][])
        .filter((c) => c[0].status === 'COMPANY_KEPT')
        .map((c) => c[0].tier)
        .sort((a, b) => a - b);
      expect(keptTiers).toEqual([9, 10]);
    });

    // =========================================================================
    // WORKBOOK GOLDEN — GMV 1 tỷ, 4R5+2R6+1R7+1R8, 6 quỹ × 20M
    // Bước 1: mỗi quỹ PAID đúng eligible & paidTotal
    // Bước 2: stack theo rank (2.5 / 7.5 / 17.5 / 37.5 triệu)
    // Bước 3: chi 80M + giữ 40M = 120M
    // =========================================================================
    describe('WORKBOOK 1B — golden fixture', () => {
      beforeEach(() => {
        setupGmv('1000000000.00');
        rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
        users.find.mockResolvedValue(workbook1BUsers());
      });

      it('CONF-WB-STEP1: mỗi quỹ R5–R8 chi đúng 20M; R9/R10 COMPANY_KEPT', async () => {
        await job.payGlobalFunds('2026-06');

        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];
        expect(calls).toHaveLength(15); // 8+4+2+1

        expect(tierPaidTotal(calls, 5)).toBe(20_000_000);
        expect(tierPaidTotal(calls, 6)).toBe(20_000_000);
        expect(tierPaidTotal(calls, 7)).toBe(20_000_000);
        expect(tierPaidTotal(calls, 8)).toBe(20_000_000);

        for (const tier of [5, 6, 7, 8]) {
          const settle = (globalSettlements.save.mock.calls as [
            { status: string; tier: number; paidTotal: string; eligibleCount: number },
          ][]).find((c) => c[0].tier === tier && c[0].status === 'PAID');
          expect(settle).toBeDefined();
          expect(Number(settle![0].paidTotal)).toBe(20_000_000);
        }

        const kept = (globalSettlements.save.mock.calls as [
          { status: string; tier: number; poolAmount: string },
        ][])
          .filter((c) => c[0].status === 'COMPANY_KEPT')
          .map((c) => c[0].tier)
          .sort((a, b) => a - b);
        expect(kept).toEqual([9, 10]);

        const keptPoolSum = (globalSettlements.save.mock.calls as [{ status: string; poolAmount: string }][])
          .filter((c) => c[0].status === 'COMPANY_KEPT')
          .reduce((s, c) => s + Number(c[0].poolAmount), 0);
        expect(keptPoolSum).toBe(40_000_000);
      });

      it('CONF-WB-STEP1-SHARES: share mỗi quỹ khớp workbook (2.5 / 5 / 10 / 20 triệu)', async () => {
        await job.payGlobalFunds('2026-06');

        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];

        // Quỹ R5: 8 người → 2.5M
        const tier5Shares = calls
          .filter((c) => c[0].idempotencyKey.includes(':5:'))
          .map((c) => c[0].payoutAmount);
        expect(tier5Shares).toHaveLength(8);
        tier5Shares.forEach((s) => expect(s).toBe(2_500_000));

        // Quỹ R6: 4 người → 5M
        const tier6Shares = calls
          .filter((c) => c[0].idempotencyKey.includes(':6:'))
          .map((c) => c[0].payoutAmount);
        expect(tier6Shares).toHaveLength(4);
        tier6Shares.forEach((s) => expect(s).toBe(5_000_000));

        // Quỹ R7: R7+R8 = 2 người → 10M
        const tier7Shares = calls
          .filter((c) => c[0].idempotencyKey.includes(':7:'))
          .map((c) => c[0].payoutAmount);
        expect(tier7Shares).toHaveLength(2);
        tier7Shares.forEach((s) => expect(s).toBe(10_000_000));

        // Quỹ R8: R8 alone → 20M
        const tier8Credits = calls.filter((c) => c[0].idempotencyKey.includes(':8:'));
        expect(tier8Credits).toHaveLength(1);
        expect(tier8Credits[0][0].payoutAmount).toBe(20_000_000);
        expect(tier8Credits[0][0].beneficiaryUserId).toBe('r8');
      });

      it('CONF-WB-STEP2: cộng dồn theo rank — 2.5 / 7.5 / 17.5 / 37.5 triệu', async () => {
        await job.payGlobalFunds('2026-06');

        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];

        // R5 (Giám đốc): chỉ quỹ R5
        expect(userTotal(calls, 'r51')).toBe(2_500_000);
        expect(userTotal(calls, 'r52')).toBe(2_500_000);
        expect(userTotal(calls, 'r53')).toBe(2_500_000);
        expect(userTotal(calls, 'r54')).toBe(2_500_000);

        // R6 (Tổng tài): R5 + R6 = 7.5M
        expect(userTotal(calls, 'r6a')).toBe(7_500_000);
        expect(userTotal(calls, 'r6b')).toBe(7_500_000);

        // R7 (Hoàng quan): 2.5 + 5 + 10 = 17.5M
        expect(userTotal(calls, 'r7')).toBe(17_500_000);

        // R8 (Hoàng quan 1 sao): 2.5 + 5 + 10 + 20 = 37.5M
        expect(userTotal(calls, 'r8')).toBe(37_500_000);

        // Cấp cao nhận nhiều hơn cấp thấp
        expect(userTotal(calls, 'r8')).toBeGreaterThan(userTotal(calls, 'r7'));
        expect(userTotal(calls, 'r7')).toBeGreaterThan(userTotal(calls, 'r6a'));
        expect(userTotal(calls, 'r6a')).toBeGreaterThan(userTotal(calls, 'r51'));
      });

      it('CONF-WB-STEP3: tổng chi 80M + công ty giữ 40M = ngân sách 120M', async () => {
        await job.payGlobalFunds('2026-06');

        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];
        const paidOut = totalPaid(calls);

        // 4×2.5 + 2×7.5 + 17.5 + 37.5 = 80M
        expect(paidOut).toBe(80_000_000);

        const r5Group = ['r51', 'r52', 'r53', 'r54'].reduce(
          (s, id) => s + userTotal(calls, id),
          0,
        );
        expect(r5Group).toBe(10_000_000);

        const r6Group = userTotal(calls, 'r6a') + userTotal(calls, 'r6b');
        expect(r6Group).toBe(15_000_000);

        const keptPoolSum = (globalSettlements.save.mock.calls as [{ status: string; poolAmount: string }][])
          .filter((c) => c[0].status === 'COMPANY_KEPT')
          .reduce((s, c) => s + Number(c[0].poolAmount), 0);

        expect(keptPoolSum).toBe(40_000_000);
        expect(paidOut + keptPoolSum).toBe(120_000_000);
      });

      it('CONF-WB-NO-REDISTRIBUTE: quỹ R9/R10 trống — R8 không nhận thêm từ R9/R10', async () => {
        await job.payGlobalFunds('2026-06');

        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];
        const r8Keys = calls
          .filter((c) => c[0].beneficiaryUserId === 'r8')
          .map((c) => c[0].idempotencyKey)
          .sort();
        expect(r8Keys).toEqual([
          'GLOBAL:2026-06:5:r8',
          'GLOBAL:2026-06:6:r8',
          'GLOBAL:2026-06:7:r8',
          'GLOBAL:2026-06:8:r8',
        ].sort());
        expect(r8Keys.every((k) => !k.includes(':9:') && !k.includes(':10:'))).toBe(true);
      });
    });

    // =========================================================================
    // CONF-38: Tier 10 không có ai đủ ĐK → COMPANY_KEPT
    // GMV=1B, 1 tier → tierPool = 20M → công ty giữ lại
    // =========================================================================
    it('CONF-38: tier 10 (sole tier) không ai đủ ĐK → COMPANY_KEPT poolAmount=20M', async () => {
      setupGmv('1000000000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([10]); // 1 tier
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 9, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 7, email: 'u2@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'COMPANY_KEPT',
          tier: 10,
          poolAmount: '20000000.00',
          eligibleCount: 0,
          reason: 'no_eligible_members',
        }),
      );
    });

    // =========================================================================
    // CONF-39: 6 quỹ riêng, sole R10 → 6 credits × 20M = 120M (max per person)
    // =========================================================================
    it('CONF-39: 6 quỹ riêng, sole R10 stack tất cả → tổng 120,000,000 TWD', async () => {
      setupGmv('1000000000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 10, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(6);

      const calls = commissions.creditIdempotent.mock.calls.map(
        (c: [{ payoutAmount: number }]) => c[0].payoutAmount,
      );
      expect(Number(calls.reduce((s: number, v: number) => s + v, 0).toFixed(2))).toBe(
        120_000_000,
      );
      calls.forEach((share: number) => expect(share).toBe(20_000_000));
    });

    // =========================================================================
    // GBL-TOTAL-BOUND: tổng chi ≤ numTiers × fundAmount (6 × 2% GMV)
    // =========================================================================
    it('GBL-TOTAL-BOUND: tổng chi ≤ 6 × fundAmount (max 12% GMV)', async () => {
      setupGmv('777777.77');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 10, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 7, email: 'u2@x.com' },
        { id: 'u3', mlmRank: 5, email: 'u3@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const calls = commissions.creditIdempotent.mock.calls.map(
        (c: [{ payoutAmount: number }]) => c[0].payoutAmount,
      );
      const grandTotal = Number(
        calls.reduce((s: number, v: number) => s + v, 0).toFixed(2),
      );
      const fundAmount = Number((777_777.77 * 0.02).toFixed(2));
      const maxBudget = fundAmount * 6;

      expect(grandTotal).toBeLessThanOrEqual(maxBudget);
      // Mọi tier có eligible → chi đúng 6 × fundAmount
      expect(grandTotal).toBeCloseTo(maxBudget, 1);
    });

    // =========================================================================
    // GBL-TIER-POOL-SUM: mỗi quỹ = fundAmount; tổng pool = numTiers × fundAmount
    // =========================================================================
    it('GBL-TIER-POOL-SUM: poolAmount mỗi tier = fundAmount; sum = 3 × fundAmount', async () => {
      setupGmv('100000.00'); // fundAmount = 2,000 mỗi quỹ
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7]);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 7, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      const settleCalls = globalSettlements.save.mock.calls.map(
        (c: [{ poolAmount: string }]) => Number(c[0].poolAmount),
      );
      const poolSum = Number(
        settleCalls.reduce((s: number, v: number) => s + v, 0).toFixed(2),
      );
      expect(poolSum).toBeCloseTo(6000, 2); // 3 quỹ × 2,000
      settleCalls.forEach((p) => expect(p).toBe(2000));
    });

    // =========================================================================
    // GBL-IDEMPOTENCY: tier đã có settlement → skip không double credit
    // =========================================================================
    it('GBL-IDEMPOTENCY: tier đã settle → bỏ qua, không double credit', async () => {
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 10, email: 'u1@x.com' }]);
      globalSettlements.findOne.mockImplementation(
        ({ where }: { where: { periodYearMonth: string; tier: number } }) => {
          if (where.tier === 5) return Promise.resolve({ id: 'existing', tier: 5 });
          return Promise.resolve(null);
        },
      );

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(5);
      const keys = commissions.creditIdempotent.mock.calls.map(
        (c: [{ idempotencyKey: string }]) => c[0].idempotencyKey,
      );
      expect(keys.every((k: string) => !k.includes(':5:'))).toBe(true);
    });

    it('GBL-NO-DOUBLE-CREDIT: chạy lại cùng tháng → 0 credit thêm', async () => {
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6]);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 6, email: 'u1@x.com' }]);
      globalSettlements.findOne.mockResolvedValue({ id: 'exists' });

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).not.toHaveBeenCalled();
    });

    // =========================================================================
    // GBL-RANK-SNAPSHOT: meta ghi rank tại thời điểm settle
    // =========================================================================
    it('GBL-RANK-SNAPSHOT: meta.rankSnapshot phản ánh rank tại thời điểm settle', async () => {
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 8, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({ rankSnapshot: 8 }),
        }),
      );
    });

    // =========================================================================
    // GBL-PAIDTOTAL: paidTotal trong settlement = tổng credits thực tế, ≤ tierPool
    // =========================================================================
    it('GBL-PAIDTOTAL: paidTotal trong settlement = tổng credit thực tế', async () => {
      setupGmv('100000.00'); // totalFund=2,000, 1 tier → tierPool=2,000
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue([
        { id: 'u1', mlmRank: 5, email: 'u1@x.com' },
        { id: 'u2', mlmRank: 5, email: 'u2@x.com' },
        { id: 'u3', mlmRank: 5, email: 'u3@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const settleCall = globalSettlements.save.mock.calls.find(
        (c: [{ status: string }]) => c[0].status === 'PAID',
      );
      expect(settleCall).toBeDefined();
      const paidTotal = Number(settleCall[0].paidTotal);
      expect(paidTotal).toBeCloseTo(2000, 2);
      expect(paidTotal).toBeLessThanOrEqual(Number(settleCall[0].poolAmount));
    });

    // =========================================================================
    // GBL-SORT-DETERMINISTIC: sort userId → thứ tự credit tất định
    // =========================================================================
    it('GBL-SORT-DETERMINISTIC: sort userId → credit theo thứ tự a, b, z', async () => {
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue([
        { id: 'z1', mlmRank: 5, email: 'z1@x.com' },
        { id: 'a1', mlmRank: 5, email: 'a1@x.com' },
        { id: 'b1', mlmRank: 5, email: 'b1@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const callOrder = commissions.creditIdempotent.mock.calls.map(
        (c: [{ beneficiaryUserId: string }]) => c[0].beneficiaryUserId,
      );
      expect(callOrder).toEqual(['a1', 'b1', 'z1']);
    });

    // =========================================================================
    // GBL-CUSTOM-PERCENT: globalFundPercent configurable
    // =========================================================================
    it('GBL-CUSTOM-PERCENT: percent=3%, 1 tier → tierPool = totalFund = 3,000', async () => {
      setupGmv('100000.00');
      financeConfig.getGlobalFundPercent.mockResolvedValue(0.03);
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue([{ id: 'u1', mlmRank: 5, email: 'u1@x.com' }]);

      await job.payGlobalFunds('2026-06');

      // totalFund = 100K × 3% = 3,000; 1 tier → tierPool = 3,000
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({ payoutAmount: 3000 }),
      );
    });

    // =========================================================================
    // GBL-ODD-SPLIT: chia pool lẻ — largest-remainder không over/under
    // =========================================================================
    it('GBL-ODD-SPLIT: 7 người chia tierPool số lẻ → tổng chính xác', async () => {
      setupGmv('500000.00'); // totalFund=10,000; 1 tier → tierPool=10,000
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue(
        Array.from({ length: 7 }, (_, i) => ({
          id: `u${i + 1}`,
          mlmRank: 5,
          email: `u${i + 1}@x.com`,
        })),
      );

      await job.payGlobalFunds('2026-06');

      const calls = commissions.creditIdempotent.mock.calls.map(
        (c: [{ payoutAmount: number }]) => c[0].payoutAmount,
      );
      const total = Number(calls.reduce((s: number, v: number) => s + v, 0).toFixed(2));
      expect(total).toBe(10_000); // đúng tierPool, không over/under
      calls.forEach((share: number) => expect(share).toBeLessThanOrEqual(10_000));
    });

    // =========================================================================
    // CONF-STACK-01: Mixed rank — cấp cao nhận nhiều hơn (6 quỹ riêng)
    // GMV=600K → fundAmount=12,000 mỗi quỹ
    // =========================================================================
    it('CONF-STACK-01: mixed rank — cấp cao nhận nhiều hơn (stack quỹ)', async () => {
      setupGmv('600000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
      users.find.mockResolvedValue([
        { id: 'uA', mlmRank: 5, email: 'uA@x.com' },
        { id: 'uB', mlmRank: 6, email: 'uB@x.com' },
        { id: 'uC', mlmRank: 7, email: 'uC@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const allCredits = commissions.creditIdempotent.mock.calls as [
        { beneficiaryUserId: string; idempotencyKey: string },
      ][];

      const uAKeys = allCredits.filter((c) => c[0].beneficiaryUserId === 'uA').map((c) => c[0].idempotencyKey);
      expect(uAKeys).toEqual(['GLOBAL:2026-06:5:uA']);

      const uBKeys = allCredits.filter((c) => c[0].beneficiaryUserId === 'uB').map((c) => c[0].idempotencyKey);
      expect(uBKeys.sort()).toEqual(['GLOBAL:2026-06:5:uB', 'GLOBAL:2026-06:6:uB'].sort());

      const uCKeys = allCredits.filter((c) => c[0].beneficiaryUserId === 'uC').map((c) => c[0].idempotencyKey);
      expect(uCKeys.sort()).toEqual([
        'GLOBAL:2026-06:5:uC',
        'GLOBAL:2026-06:6:uC',
        'GLOBAL:2026-06:7:uC',
      ].sort());

      const totalFor = (id: string) =>
        (allCredits as [{ beneficiaryUserId: string; payoutAmount: number }][])
          .filter((c) => c[0].beneficiaryUserId === id)
          .reduce((s, c) => s + c[0].payoutAmount, 0);

      expect(totalFor('uC')).toBeGreaterThan(totalFor('uB'));
      expect(totalFor('uB')).toBeGreaterThan(totalFor('uA'));

      const keptTiers = (globalSettlements.save.mock.calls as [{ status: string; tier: number }][])
        .filter((c) => c[0].status === 'COMPANY_KEPT')
        .map((c) => c[0].tier)
        .sort((a, b) => a - b);
      expect(keptTiers).toEqual([8, 9, 10]);
    });

    // =========================================================================
    // CONF-STACK-02: số tiền chính xác — mỗi quỹ 12,000 TWD
    // Tier5(3ppl)=4,000 | Tier6(2ppl)=6,000 | Tier7(1ppl)=12,000
    // uC tổng = 4,000+6,000+12,000 = 22,000
    // =========================================================================
    it('CONF-STACK-02: số tiền chính xác — mỗi quỹ 12,000; uC nhận 22,000', async () => {
      setupGmv('600000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
      users.find.mockResolvedValue([
        { id: 'uA', mlmRank: 5, email: 'uA@x.com' },
        { id: 'uB', mlmRank: 6, email: 'uB@x.com' },
        { id: 'uC', mlmRank: 7, email: 'uC@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const allCredits = commissions.creditIdempotent.mock.calls as [
        { beneficiaryUserId: string; payoutAmount: number; idempotencyKey: string },
      ][];

      const tier5Total = allCredits
        .filter((c) => c[0].idempotencyKey.includes(':5:'))
        .reduce((s, c) => s + c[0].payoutAmount, 0);
      expect(Number(tier5Total.toFixed(2))).toBe(12_000);

      const tier6Credits = allCredits.filter((c) => c[0].idempotencyKey.includes(':6:'));
      expect(tier6Credits).toHaveLength(2);
      tier6Credits.forEach((c) => expect(c[0].payoutAmount).toBe(6000));

      const tier7Credits = allCredits.filter((c) => c[0].idempotencyKey.includes(':7:'));
      expect(tier7Credits).toHaveLength(1);
      expect(tier7Credits[0][0].payoutAmount).toBe(12_000);
      expect(tier7Credits[0][0].beneficiaryUserId).toBe('uC');

      const uCTotal = allCredits
        .filter((c) => c[0].beneficiaryUserId === 'uC')
        .reduce((s, c) => s + c[0].payoutAmount, 0);
      expect(uCTotal).toBe(22_000);
    });

    // =========================================================================
    // CONF-STACK-03: quỹ tier trống → COMPANY_KEPT, không redistribute
    // =========================================================================
    it('CONF-STACK-03: quỹ R9/R10 trống → COMPANY_KEPT; uA chỉ nhận quỹ R8', async () => {
      setupGmv('600000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([8, 9, 10]);
      users.find.mockResolvedValue([
        { id: 'uA', mlmRank: 8, email: 'uA@x.com' },
      ]);

      await job.payGlobalFunds('2026-06');

      const tier8Credits = (commissions.creditIdempotent.mock.calls as [{ idempotencyKey: string }][])
        .filter((c) => c[0].idempotencyKey.includes(':8:'));
      expect(tier8Credits).toHaveLength(1);

      const keptTiers = (globalSettlements.save.mock.calls as [{ status: string; tier: number }][])
        .filter((c) => c[0].status === 'COMPANY_KEPT')
        .map((c) => c[0].tier)
        .sort((a, b) => a - b);
      expect(keptTiers).toEqual([9, 10]);

      const uACredits = (commissions.creditIdempotent.mock.calls as [{ beneficiaryUserId: string }][])
        .filter((c) => c[0].beneficiaryUserId === 'uA');
      expect(uACredits).toHaveLength(1);
    });

  }); // end describe('payGlobalFunds')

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
