import { CommissionType } from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { UserStatus } from '../../common/constants/user-status';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';
import { quarterRangeSettlement } from './settlement-time';

describe('QuarterlyGlobalFundJob', () => {
  const Q = '2026Q2';
  const FX_LOCK = {
    periodKey: Q,
    fxDate: new Date('2026-06-30T16:00:00.000Z'),
    asOf: new Date('2026-07-01T04:00:00.000Z'),
    source: 'manual',
    rates: { USD: 0.031, MYR: 0.12, SGD: 0.04, VND: 800 },
  };

  const orders = { createQueryBuilder: jest.fn(), find: jest.fn() };
  const users = { find: jest.fn() };
  const ledger = { find: jest.fn() };
  const batches = {
    findOne: jest.fn(),
    save: jest.fn(async (x: unknown) => ({ ...(x as object), id: 'batch-1' })),
    create: jest.fn((data: unknown) => data),
  };
  const globalSettlements = {
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockResolvedValue([]),
    save: jest.fn(async (x: unknown) => x),
    create: jest.fn((data: unknown) => data),
  };
  let storedSnaps: Array<{
    userId: string;
    mlmRank: number;
    accountStatus: string;
    periodKey: string;
  }> = [];
  const rankSnapshots = {
    find: jest.fn(async () => storedSnaps),
    count: jest.fn(async () => storedSnaps.length),
    save: jest.fn(async (rows: typeof storedSnaps) => {
      storedSnaps = Array.isArray(rows) ? rows : [rows];
      return storedSnaps;
    }),
    create: jest.fn((data: unknown) => data),
  };
  const fxLocks = {
    findOne: jest.fn().mockResolvedValue(FX_LOCK),
    find: jest.fn().mockResolvedValue([]),
    save: jest.fn(async (x: unknown) => x),
    create: jest.fn((data: unknown) => data),
  };
  const commissions = { creditIdempotent: jest.fn() };
  const financeConfig = { getGlobalFundPercent: jest.fn().mockResolvedValue(0.02) };
  const rankConfig = {
    getGlobalFundTiers: jest.fn().mockResolvedValue([5, 6, 7, 8, 9, 10]),
  };
  const fx = {
    resolveRatesAsOf: jest.fn().mockResolvedValue({
      asOf: FX_LOCK.asOf.toISOString(),
      source: 'manual',
      rates: FX_LOCK.rates,
    }),
    getLatestRates: jest.fn(),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };

  let job: QuarterlyGlobalFundJob;

  function setupGmv(gmvStr: string) {
    const qb = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ gmv: gmvStr, orderCount: '1' }),
    };
    orders.createQueryBuilder.mockReturnValue(qb);
    return qb;
  }

  function member(
    id: string,
    mlmRank: number,
    status: string = UserStatus.ACTIVE,
  ) {
    return { id, mlmRank, email: `${id}@x.com`, status, fullName: null };
  }

  function workbook1BUsers() {
    return [
      ...Array.from({ length: 4 }, (_, i) => member(`r5${i + 1}`, 5)),
      member('r6a', 6),
      member('r6b', 6),
      member('r7', 7),
      member('r8', 8),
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
    return Number(calls.reduce((s, c) => s + c[0].payoutAmount, 0).toFixed(2));
  }
  function userTotal(calls: GlobalCreditCall[], userId: string): number {
    return totalPaid(calls.filter((c) => c[0].beneficiaryUserId === userId));
  }
  function tierPaidTotal(calls: GlobalCreditCall[], tier: number): number {
    return totalPaid(
      calls.filter((c) => c[0].idempotencyKey.includes(`:${tier}:`)),
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    ledger.find.mockResolvedValue([]); // no earlier attempt of the quarter
    // the job sums what each ledger row actually pays (MQ-03: a whole share)
    commissions.creditIdempotent.mockImplementation(async (i: { payableTwd: number }) => ({ payoutAmount: String(i.payableTwd) }));
    storedSnaps = [];
    globalSettlements.findOne.mockResolvedValue(null);
    globalSettlements.find.mockResolvedValue([]);
    fxLocks.findOne.mockResolvedValue(FX_LOCK);
    financeConfig.getGlobalFundPercent.mockResolvedValue(0.02);
    rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6, 7, 8, 9, 10]);
    job = new QuarterlyGlobalFundJob(
      orders as never,
      users as never,
      ledger as never,
      batches as never,
      globalSettlements as never,
      rankSnapshots as never,
      fxLocks as never,
      commissions as never,
      rankConfig as never,
      financeConfig as never,
      fx as never,
      audit as never,
      notify as never,
    );
  });

  describe('payGlobalFunds', () => {
    beforeEach(() => {
      setupGmv('100000.00');
    });

    it('GMV base = sales_eligible_at in GMT+8 quarter, exclude REFUNDED', async () => {
      users.find.mockResolvedValue([member('u1', 5)]);
      globalSettlements.findOne.mockResolvedValue({ id: 'skip-payout' });

      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);

      const qb = orders.createQueryBuilder.mock.results[0]?.value as {
        where: jest.Mock;
        andWhere: jest.Mock;
      };
      const { start, end } = quarterRangeSettlement(Q);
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

    it('GBL-SMOKE: creditIdempotent type GLOBAL and GLOBAL:YYYYQn key', async () => {
      users.find.mockResolvedValue([
        member('u1', 5),
        member('u2', 6),
        member('u3', 10),
      ]);

      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);

      expect(rankConfig.getGlobalFundTiers).toHaveBeenCalled();
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: 'u1',
          idempotencyKey: 'GLOBAL:2026Q2:5:u1',
        }),
      );
    });

    it('GBL-ZERO-GMV: GMV = 0 → không phân phối', async () => {
      setupGmv('0');
      users.find.mockResolvedValue([member('u1', 10)]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      const paid = await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(paid).toBe(false);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    });

    it('GBL-COMPANY-KEPT: không ai đủ ĐK tier → COMPANY_KEPT', async () => {
      users.find.mockResolvedValue([member('u1', 3)]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'COMPANY_KEPT' }),
      );
    });

    it('CONF-35: quỹ R5 — 8 người ≥R5 → 2,500,000/người', async () => {
      setupGmv('1000000000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue(workbook1BUsers());
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(8);
      const calls = commissions.creditIdempotent.mock.calls.map(
        (c: [{ payoutAmount: number }]) => c[0].payoutAmount,
      );
      expect(calls[0]).toBe(2_500_000);
    });

    it('CONF-37: R7 stack quỹ R5+R6+R7 → 17,500,000 TWD', async () => {
      setupGmv('1000000000.00');
      users.find.mockResolvedValue(workbook1BUsers());
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      const r7Credits = (
        commissions.creditIdempotent.mock.calls as [
          { beneficiaryUserId: string; payoutAmount: number; idempotencyKey: string },
        ][]
      ).filter((c) => c[0].beneficiaryUserId === 'r7');
      expect(r7Credits).toHaveLength(3);
      expect(r7Credits.reduce((s, c) => s + c[0].payoutAmount, 0)).toBe(
        17_500_000,
      );
      expect(r7Credits.map((c) => c[0].idempotencyKey).sort()).toEqual(
        ['GLOBAL:2026Q2:5:r7', 'GLOBAL:2026Q2:6:r7', 'GLOBAL:2026Q2:7:r7'].sort(),
      );
    });

    describe('WORKBOOK 1B — golden fixture', () => {
      beforeEach(() => {
        setupGmv('1000000000.00');
        users.find.mockResolvedValue(workbook1BUsers());
      });

      it('CONF-WB-STEP1: R5–R8 chi 20M; R9/R10 COMPANY_KEPT', async () => {
        await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
        await job.payGlobalFunds(Q, FX_LOCK as never);
        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];
        expect(calls).toHaveLength(15);
        expect(tierPaidTotal(calls, 5)).toBe(20_000_000);
        expect(tierPaidTotal(calls, 8)).toBe(20_000_000);
        const kept = (
          globalSettlements.save.mock.calls as [{ status: string; tier: number }][]
        )
          .filter((c) => c[0].status === 'COMPANY_KEPT')
          .map((c) => c[0].tier)
          .sort((a, b) => a - b);
        expect(kept).toEqual([9, 10]);
      });

      it('CONF-WB-STEP2: cộng dồn 2.5 / 7.5 / 17.5 / 37.5 triệu', async () => {
        await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
        await job.payGlobalFunds(Q, FX_LOCK as never);
        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];
        expect(userTotal(calls, 'r51')).toBe(2_500_000);
        expect(userTotal(calls, 'r6a')).toBe(7_500_000);
        expect(userTotal(calls, 'r7')).toBe(17_500_000);
        expect(userTotal(calls, 'r8')).toBe(37_500_000);
      });

      it('CONF-WB-STEP3: chi 80M + giữ 40M = 120M', async () => {
        await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
        await job.payGlobalFunds(Q, FX_LOCK as never);
        const calls = commissions.creditIdempotent.mock.calls as GlobalCreditCall[];
        expect(totalPaid(calls)).toBe(80_000_000);
        const keptPoolSum = (
          globalSettlements.save.mock.calls as [
            { status: string; poolAmount: string },
          ][]
        )
          .filter((c) => c[0].status === 'COMPANY_KEPT')
          .reduce((s, c) => s + Number(c[0].poolAmount), 0);
        expect(keptPoolSum).toBe(40_000_000);
      });
    });

    it('GBL-CUSTOM-PERCENT: percent=3%, 1 tier → 3,000', async () => {
      setupGmv('100000.00');
      financeConfig.getGlobalFundPercent.mockResolvedValue(0.03);
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      users.find.mockResolvedValue([member('u1', 5)]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({ payoutAmount: 3000 }),
      );
    });

    it('GBL-IDEMPOTENCY: tier đã settle → bỏ qua', async () => {
      users.find.mockResolvedValue([member('u1', 10)]);
      globalSettlements.findOne.mockImplementation(
        ({ where }: { where: { tier: number } }) => {
          if (where.tier === 5) return Promise.resolve({ id: 'existing', tier: 5 });
          return Promise.resolve(null);
        },
      );
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      const keys = commissions.creditIdempotent.mock.calls.map(
        (c: [{ idempotencyKey: string }]) => c[0].idempotencyKey,
      );
      expect(keys.every((k: string) => !k.includes(':5:'))).toBe(true);
    });

    it('GBL-NO-DOUBLE-CREDIT: chạy lại cùng quý → 0 credit thêm', async () => {
      rankConfig.getGlobalFundTiers.mockResolvedValue([5, 6]);
      users.find.mockResolvedValue([member('u1', 6)]);
      globalSettlements.findOne.mockResolvedValue({ id: 'exists' });
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    });

    it('CONF-STACK-02: uC nhận 22,000 từ 3 quỹ', async () => {
      setupGmv('600000.00');
      users.find.mockResolvedValue([
        member('uA', 5),
        member('uB', 6),
        member('uC', 7),
      ]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      const allCredits = commissions.creditIdempotent.mock.calls as [
        { beneficiaryUserId: string; payoutAmount: number },
      ][];
      const uCTotal = allCredits
        .filter((c) => c[0].beneficiaryUserId === 'uC')
        .reduce((s, c) => s + c[0].payoutAmount, 0);
      expect(uCTotal).toBe(22_000);
    });
  });

  describe('spec §12', () => {
    it('nâng hạng sau cutoff không đổi quỹ — đọc snapshot, không rank hiện tại', async () => {
      setupGmv('100000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      storedSnaps = [
        {
          userId: 'u1',
          mlmRank: 4,
          accountStatus: UserStatus.ACTIVE,
          periodKey: Q,
        },
      ];
      users.find.mockResolvedValue([member('u1', 8)]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'COMPANY_KEPT' }),
      );
    });

    it('fund percent 0% pays nothing (an admin who saved 0 means no fund)', async () => {
      setupGmv('100000.00');
      financeConfig.getGlobalFundPercent.mockResolvedValue(0);
      users.find.mockResolvedValue([member('u1', 5)]);
      await job.ensureRankSnapshot(Q);
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(globalSettlements.save).toHaveBeenCalledWith(expect.objectContaining({ poolAmount: '0.00', paidTotal: '0.00' }));
    });

    it('LOCKED tại snapshot không chia quỹ', async () => {
      setupGmv('100000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      storedSnaps = [
        {
          userId: 'u1',
          mlmRank: 10,
          accountStatus: UserStatus.LOCKED,
          periodKey: Q,
        },
      ];
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    });

    it('đơn eligible sang quý sau không vào GMV quý này (range Q2)', async () => {
      const qb = setupGmv('0');
      users.find.mockResolvedValue([member('u1', 5)]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      const { start, end } = quarterRangeSettlement(Q);
      expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at >= :start', {
        start,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at < :end', {
        end,
      });
      // 2026-07-05 is after end (2026-06-30T16:00Z)
      expect(end.toISOString()).toBe('2026-06-30T16:00:00.000Z');
    });

    it('run muộn vẫn dùng snapshot đã khóa, không recapture', async () => {
      setupGmv('100000.00');
      rankConfig.getGlobalFundTiers.mockResolvedValue([5]);
      storedSnaps = [
        {
          userId: 'u1',
          mlmRank: 5,
          accountStatus: UserStatus.ACTIVE,
          periodKey: Q,
        },
      ];
      users.find.mockResolvedValue([member('u1', 10)]);
      await job.ensureRankSnapshot(Q); // as the 00:00 cron does before the 02:00 run
      await job.payGlobalFunds(Q, FX_LOCK as never);
      expect(rankSnapshots.save).not.toHaveBeenCalled();
      expect(commissions.creditIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          beneficiaryRank: 5,
          meta: expect.objectContaining({ rankSnapshot: 5, periodKey: Q }),
        }),
      );
    });
  });

  describe('runForQuarter skip monthly PAID', () => {
    it('bỏ qua quý nếu bất kỳ tháng nào đã GLOBAL PAID', async () => {
      globalSettlements.find.mockResolvedValue([
        { periodYearMonth: '2026-05', tier: 5, status: 'PAID' },
      ]);
      const result = await job.runForQuarter(Q);
      expect(result.status).toBe('SKIPPED_MONTHLY_PAID');
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    });
  });
});
