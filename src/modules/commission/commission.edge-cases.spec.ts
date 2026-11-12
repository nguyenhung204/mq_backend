import { monthRangeSettlement } from './settlement-time';
import {
  calcDifferential,
  teamPercentForRank,
} from './differential.engine';
import { allocateEvenlyMoney } from './money-alloc';
import {
  CommissionLedgerStatus,
  CommissionType,
  isCommissionPayoutHeld,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
} from '../../common/constants/commission.constants';
import { CommissionLedgerService } from './commission-ledger.service';

/**
 * Simulate payTeamBonuses under A3: each leaf personalPv walks upline;
 * leaf does not earn on own volume (includeSelf=false).
 */
function teamPayoutsByBeneficiary(
  tree: Array<{ id: string; rank: number; referrerId: string | null; personalPv: number }>,
): Map<string, number> {
  const byId = new Map(tree.map((u) => [u.id, u]));
  const totals = new Map<string, number>();
  for (const leaf of tree) {
    if (leaf.personalPv <= 0) continue;
    const chain: typeof tree = [];
    let cur: (typeof tree)[0] | undefined = leaf;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.push(cur);
      cur = cur.referrerId ? byId.get(cur.referrerId) : undefined;
    }
    const ranks = chain.map((c) => c.rank);
    const results = calcDifferential(ranks, leaf.personalPv, { includeSelf: false });
    for (const r of results) {
      if (r.pay <= 0) continue;
      const id = chain[r.index].id;
      totals.set(id, (totals.get(id) ?? 0) + r.pay);
    }
  }
  return totals;
}

describe('Commission extra edge cases', () => {
  describe('TEAM-EDGE-MULTI — nhiều lá trên cùng nhánh (A3)', () => {
    it('upline nhận tổng differential; lá không nhận trên tự mua', () => {
      const tree = [
        { id: 'me', rank: 7, referrerId: null, personalPv: 0 },
        { id: 'b', rank: 3, referrerId: 'me', personalPv: 20_000_000 },
        { id: 'c', rank: 5, referrerId: 'b', personalPv: 80_000_000 },
      ];
      const pays = teamPayoutsByBeneficiary(tree);

      // From C 80M: C=0, B=0, Me=4% → 3.2M
      // From B 20M: B=0, Me=8% → 1.6M
      expect(pays.get('c') ?? 0).toBe(0);
      expect(pays.get('b') ?? 0).toBe(0);
      expect(pays.get('me')).toBe(4_800_000);
      expect(pays.get('me')).not.toBe(100_000_000 * 0.04);
    });
  });

  describe('TEAM-EDGE-A3-SELF — tự mua không tính cho chính mình', () => {
    it('A3: lá nhận 0; upline vẫn Diff%', () => {
      const r = calcDifferential([5, 7], 10_000_000, { includeSelf: false });
      expect(r[0].pay).toBe(0);
      expect(r[1].pay).toBe(10_000_000 * 0.04);
      expect(teamPercentForRank(5)).toBe(0.06);
    });
  });

  describe('TEAM-DEEP — chuỗi 4–5 tầng (A3 includeSelf=false)', () => {
    const V = 100_000_000;

    it('4A tăng dần D3→C4→B5→Me7', () => {
      const r = calcDifferential([3, 4, 5, 7], V, { includeSelf: false });
      expect(r.map((x) => x.pay)).toEqual([0, 2_000_000, 2_000_000, 4_000_000]);
    });

    it('4B nén D5→C3→B7→Me10', () => {
      const r = calcDifferential([5, 3, 7, 10], V, { includeSelf: false });
      expect(r.map((x) => x.pay)).toEqual([0, 0, 4_000_000, 3_000_000]);
    });

    it('5A đủ tầng E1→D3→C5→B7→Me10', () => {
      const r = calcDifferential([1, 3, 5, 7, 10], V, { includeSelf: false });
      expect(r.reduce((s, x) => s + x.pay, 0)).toBe(13_000_000);
      expect(r[4].pay).toBe(3_000_000);
    });

    it('5B vượt cấp → mọi người 0', () => {
      const r = calcDifferential([7, 5, 3, 4, 6], V, { includeSelf: false });
      expect(r.every((x) => x.pay === 0)).toBe(true);
    });

    it('5C đồng cấp E3→D3→C5→B5→Me7', () => {
      const r = calcDifferential([3, 3, 5, 5, 7], V, { includeSelf: false });
      expect(r.map((x) => x.pay)).toEqual([0, 0, 4_000_000, 0, 4_000_000]);
    });
  });

  describe('TIME-EDGE-GMT8 — biên tháng GMT+8', () => {
    it('orders at last ms of GMT+8 month belong; first ms next month excluded', () => {
      const { start, end } = monthRangeSettlement('2026-06');
      expect(start.toISOString()).toBe('2026-05-31T16:00:00.000Z');
      expect(end.toISOString()).toBe('2026-06-30T16:00:00.000Z');

      const lastIn = new Date('2026-06-30T15:59:59.999Z'); // 23:59:59.999 GMT+8
      const firstOut = new Date('2026-06-30T16:00:00.000Z'); // 00:00 GMT+8 Jul 1
      expect(lastIn >= start && lastIn < end).toBe(true);
      expect(firstOut >= start && firstOut < end).toBe(false);
    });
  });

  describe('REF-EDGE-THRESHOLD — ngưỡng 2000', () => {
    it('1999.99 no referral; 2000 yes', () => {
      expect(1999.99 >= REFERRAL_MIN_ORDER_SUBTOTAL_TWD).toBe(false);
      expect(2000 >= REFERRAL_MIN_ORDER_SUBTOTAL_TWD).toBe(true);
    });
  });

  describe('LOY-EDGE-QUALIFY-ORDER — đơn lẻ không SUM', () => {
    it('max order decides qualify', () => {
      const orders = [500, 500, 500, 500, 500];
      const maxOrder = Math.max(...orders);
      const sum = orders.reduce((a, b) => a + b, 0);
      expect(sum).toBe(2500);
      expect(maxOrder >= LOYALTY_MONTHLY_THRESHOLD_TWD).toBe(false);

      const orders2 = [500, 2000];
      expect(Math.max(...orders2) >= LOYALTY_MONTHLY_THRESHOLD_TWD).toBe(true);
    });
  });

  describe('GBL-EDGE-ODD — chia pool số người lẻ', () => {
    it('3 recipients reconcile exactly', () => {
      const shares = allocateEvenlyMoney(100, 3);
      expect(Number(shares.reduce((a, b) => a + b, 0).toFixed(2))).toBe(100);
    });
    it('7 recipients reconcile exactly', () => {
      const shares = allocateEvenlyMoney(100, 7);
      expect(Number(shares.reduce((a, b) => a + b, 0).toFixed(2))).toBe(100);
    });
  });
});

describe('CommissionLedgerService hold + reversal', () => {
  const ledgerRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((x: unknown) => x),
    save: jest.fn(async (x: unknown) => ({ id: 'led-1', ...(x as object) })),
    createQueryBuilder: jest.fn(),
    manager: { transaction: jest.fn() },
  };
  const walletLedger = { credit: jest.fn(), debitAvailable: jest.fn() };
  const notify = { toUser: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const fxService = {
    getLatestRates: jest.fn().mockResolvedValue({
      rates: { TWD: 1, USD: 0.031 },
    }),
  };

  let svc: CommissionLedgerService;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new CommissionLedgerService(
      ledgerRepo as never,
      walletLedger as never,
      notify as never,
      audit as never,
      fxService as never,
      { getPointUsdValue: jest.fn().mockResolvedValue(0.99999) } as never,
    );
  });

  afterAll(() => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
  });


  /** Fake transactional manager over a single stored ledger row (R1: reads happen under lock). */
  function txOver(rows: Array<Record<string, unknown>>) {
    ledgerRepo.manager.transaction.mockImplementation(
      async (fn: (em: unknown) => unknown) => {
        const em = {
          getRepository: () => ({
            findOne: async ({ where }: { where: Record<string, unknown> }) =>
              rows.find((r) =>
                where.id ? r.id === where.id : r.idempotencyKey === where.idempotencyKey,
              ) ?? null,
            create: (x: unknown) => x,
            save: async (x: Record<string, unknown>) => {
              if (!x.id) x.id = 'rev-x';
              return x;
            },
          }),
        };
        return fn(em);
      },
    );
  }

  it('HOLD-EDGE-01: hold=true → PENDING, no wallet credit', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    expect(isCommissionPayoutHeld()).toBe(true);
    ledgerRepo.findOne.mockResolvedValue(null);

    const row = await svc.creditIdempotent({
      type: CommissionType.TEAM,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 7,
      payoutAmount: 1000,
      baseAmount: 10000,
      ratePercent: 10,
      idempotencyKey: 'TEAM:hold:1',
    });

    expect(row.status).toBe(CommissionLedgerStatus.PENDING);
    expect(walletLedger.credit).not.toHaveBeenCalled();
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'commission.team.hold' }),
    );
  });

  it('HOLD-EDGE-02: hold=false → credits wallet path', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    expect(isCommissionPayoutHeld()).toBe(false);
    ledgerRepo.findOne.mockResolvedValue(null);
    ledgerRepo.manager.transaction.mockImplementation(async (fn: (em: unknown) => unknown) => {
      const em = {
        getRepository: () => ({
          create: (x: unknown) => x,
          save: async (x: Record<string, unknown>) => {
            x.status = CommissionLedgerStatus.CREDITED;
            x.walletTxId = 'tx-1';
            x.creditedAt = new Date();
            x.id = 'led-2';
            return x;
          },
        }),
      };
      walletLedger.credit.mockResolvedValue({ id: 'tx-1' });
      return fn(em);
    });

    const row = await svc.creditIdempotent({
      type: CommissionType.REFERRAL,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 5,
      payoutAmount: 9000,
      baseAmount: 100000,
      ratePercent: 9,
      idempotencyKey: 'REFERRAL:ord-1',
      sourceOrderId: 'ord-1',
    });

    expect(row.status).toBe(CommissionLedgerStatus.CREDITED);
    expect(walletLedger.credit).toHaveBeenCalled();
  });

  it('REF-REV-PENDING: reverse voids PENDING original', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    ledgerRepo.find.mockResolvedValue([
      {
        id: 'led-p',
        type: CommissionType.REFERRAL,
        status: CommissionLedgerStatus.PENDING,
        idempotencyKey: 'REFERRAL:ord-9',
        sourceOrderId: 'ord-9',
        beneficiaryUserId: 'u1',
        beneficiaryRank: 5,
        baseAmount: '100.00',
        ratePercent: '9.0000',
        payoutAmount: '9.00',
        meta: {},
      },
    ]);
    ledgerRepo.findOne.mockResolvedValue(null);
    txOver(await ledgerRepo.find());

    const reversed = await svc.reverseBySourceOrderIdempotent('ord-9');
    expect(reversed?.status).toBe(CommissionLedgerStatus.VOID);
  });

  it('REF-REV-IDEMPOTENT: second reverse is no-op when REVERSE key exists', async () => {
    ledgerRepo.find.mockResolvedValue([
      {
        id: 'led-c',
        type: CommissionType.REFERRAL,
        status: CommissionLedgerStatus.CREDITED,
        idempotencyKey: 'REFERRAL:ord-8',
        sourceOrderId: 'ord-8',
        beneficiaryUserId: 'u1',
        beneficiaryRank: 5,
        baseAmount: '100.00',
        ratePercent: '9.0000',
        payoutAmount: '9.00',
        meta: {},
      },
    ]);
    txOver([
      ...(await ledgerRepo.find()),
      {
        id: 'led-rev',
        idempotencyKey: 'REVERSE:REFERRAL:ord-8',
        status: CommissionLedgerStatus.VOID,
      },
    ]);

    const reversed = await svc.reverseBySourceOrderIdempotent('ord-8');
    expect(reversed?.id).toBe('led-rev');
  });

  it('HOLD flush: hold=true → no-op', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    ledgerRepo.createQueryBuilder = jest.fn(() => ({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ id: 'p1' }]),
    }));
    const result = await svc.flushPendingCredits();
    expect(result).toEqual({ flushed: 0, skipped: 0 });
    expect(walletLedger.credit).not.toHaveBeenCalled();
  });

  it('HOLD flush: hold=false → credits PENDING rows', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    ledgerRepo.createQueryBuilder = jest.fn(() => ({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          id: 'p1',
          type: CommissionType.TEAM,
          beneficiaryUserId: 'u1',
          payoutAmount: '1000.00',
          status: CommissionLedgerStatus.PENDING,
          walletTxId: null,
          idempotencyKey: 'TEAM:flush:1',
          meta: {},
        },
      ]),
    }));
    ledgerRepo.manager.transaction.mockImplementation(async (fn: (em: unknown) => unknown) => {
      const em = {
        getRepository: () => ({
          findOne: async () => ({
            id: 'p1',
            type: CommissionType.TEAM,
            beneficiaryUserId: 'u1',
            payoutAmount: '1000.00',
            status: CommissionLedgerStatus.PENDING,
            walletTxId: null,
            idempotencyKey: 'TEAM:flush:1',
            meta: {},
          }),
          save: async (x: Record<string, unknown>) => x,
        }),
      };
      walletLedger.credit.mockResolvedValue({ id: 'tx-flush' });
      return fn(em);
    });

    const result = await svc.flushPendingCredits();
    expect(result.flushed).toBe(1);
    expect(walletLedger.credit).toHaveBeenCalled();
  });

  it('REF-REV-CREDITED: debits wallet once for CREDITED reverse', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    ledgerRepo.find.mockResolvedValue([
      {
        id: 'led-c',
        type: CommissionType.REFERRAL,
        status: CommissionLedgerStatus.CREDITED,
        idempotencyKey: 'REFERRAL:ord-debit',
        sourceOrderId: 'ord-debit',
        beneficiaryUserId: 'u1',
        beneficiaryRank: 5,
        baseAmount: '100.00',
        ratePercent: '9.0000',
        payoutAmount: '9.00',
        walletTxId: 'tx-orig',
        meta: { points: 0.28, currency: 'PTS' },
      },
    ]);
    ledgerRepo.findOne.mockResolvedValue(null);
    ledgerRepo.manager.transaction.mockImplementation(async (fn: (em: unknown) => unknown) => {
      const saved: Record<string, unknown>[] = [];
      const em = {
        getRepository: () => ({
          findOne: async ({ where }: { where: Record<string, unknown> }) => {
            if (where.id === 'led-c') {
              return {
                id: 'led-c',
                type: CommissionType.REFERRAL,
                status: CommissionLedgerStatus.CREDITED,
                idempotencyKey: 'REFERRAL:ord-debit',
                sourceOrderId: 'ord-debit',
                beneficiaryUserId: 'u1',
                beneficiaryRank: 5,
                baseAmount: '100.00',
                ratePercent: '9.0000',
                payoutAmount: '9.00',
                walletTxId: 'tx-orig',
                meta: { points: 0.28, currency: 'PTS' },
              };
            }
            if (where.idempotencyKey) {
              return saved.find((s) => s.idempotencyKey === where.idempotencyKey) ?? null;
            }
            return null;
          },
          create: (x: unknown) => x,
          save: async (x: Record<string, unknown>) => {
            if (!x.id) x.id = `rev-${saved.length}`;
            saved.push(x);
            return x;
          },
        }),
      };
      walletLedger.debitAvailable.mockResolvedValue({ id: 'tx-debit' });
      return fn(em);
    });

    const reversed = await svc.reverseBySourceOrderIdempotent('ord-debit');
    expect(walletLedger.debitAvailable).toHaveBeenCalledTimes(1);
    // debit == credited POINTS (meta.points), never the TWD payoutAmount (9.00)
    expect(walletLedger.debitAvailable.mock.calls[0][0].amount).toBe('0.28');
    expect(reversed?.walletTxId).toBe('tx-debit');
  });
});
