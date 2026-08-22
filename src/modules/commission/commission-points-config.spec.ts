import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import { CommissionLedgerService } from './commission-ledger.service';
import { convertCommissionTwdToPoints, convertPointsToTwd } from './points-conversion';

const FX_USD = 0.031;
const REFERRAL_TWD = 180;
const TEAM_TWD = 1000;
const LOYALTY_TWD = 28_000;

describe('Commission payout vs finance-config pointUsdValue', () => {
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
      rates: { TWD: 1, USD: FX_USD },
    }),
  };
  const financeConfig = {
    getPointUsdValue: jest.fn().mockResolvedValue(0.99999),
  };

  let svc: CommissionLedgerService;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  beforeEach(() => {
    jest.clearAllMocks();
    fxService.getLatestRates.mockResolvedValue({
      rates: { TWD: 1, USD: FX_USD },
    });
    financeConfig.getPointUsdValue.mockResolvedValue(0.99999);
    svc = new CommissionLedgerService(
      ledgerRepo as never,
      walletLedger as never,
      notify as never,
      audit as never,
      fxService as never,
      financeConfig as never,
    );
  });

  afterAll(() => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
  });

  function mockImmediateCredit() {
    ledgerRepo.findOne.mockResolvedValue(null);
    ledgerRepo.manager.transaction.mockImplementation(
      async (fn: (em: unknown) => unknown) => {
        const em = {
          getRepository: () => ({
            create: (x: unknown) => x,
            save: async (x: Record<string, unknown>) => {
              x.status = CommissionLedgerStatus.CREDITED;
              x.walletTxId = 'tx-1';
              x.creditedAt = new Date();
              x.id = 'led-credit';
              return x;
            },
          }),
        };
        walletLedger.credit.mockResolvedValue({ id: 'tx-1' });
        return fn(em);
      },
    );
  }

  it('credits referral 180 TWD at default peg 0.99999 → 5.58 PTS', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    mockImmediateCredit();

    await svc.creditIdempotent({
      type: CommissionType.REFERRAL,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 5,
      payoutAmount: REFERRAL_TWD,
      baseAmount: 2000,
      ratePercent: 9,
      idempotencyKey: 'REFERRAL:peg-default',
      sourceOrderId: 'ord-peg-default',
    });

    expect(financeConfig.getPointUsdValue).toHaveBeenCalled();
    expect(walletLedger.credit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '5.58',
        meta: expect.objectContaining({
          currency: 'PTS',
          payoutAmountTwd: REFERRAL_TWD,
          points: 5.58,
          fxRateTwdUsd: FX_USD,
          pointUsdValue: 0.99999,
        }),
      }),
      expect.anything(),
    );
  });

  it('credits same 180 TWD at Super Admin peg 0.5 → 11.16 PTS', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    financeConfig.getPointUsdValue.mockResolvedValue(0.5);
    mockImmediateCredit();

    await svc.creditIdempotent({
      type: CommissionType.REFERRAL,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 5,
      payoutAmount: REFERRAL_TWD,
      baseAmount: 2000,
      ratePercent: 9,
      idempotencyKey: 'REFERRAL:peg-half',
      sourceOrderId: 'ord-peg-half',
    });

    expect(walletLedger.credit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '11.16',
        meta: expect.objectContaining({
          points: 11.16,
          pointUsdValue: 0.5,
        }),
      }),
      expect.anything(),
    );
  });

  it('credits team 1000 TWD and loyalty 28000 TWD at default peg', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    mockImmediateCredit();

    await svc.creditIdempotent({
      type: CommissionType.TEAM,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 7,
      payoutAmount: TEAM_TWD,
      baseAmount: 10_000,
      ratePercent: 10,
      idempotencyKey: 'TEAM:peg-default',
    });
    expect(walletLedger.credit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: convertCommissionTwdToPoints(TEAM_TWD, FX_USD).toFixed(2),
      }),
      expect.anything(),
    );

    await svc.creditIdempotent({
      type: CommissionType.LOYALTY,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 5,
      payoutAmount: LOYALTY_TWD,
      baseAmount: LOYALTY_TWD,
      ratePercent: 100,
      idempotencyKey: 'LOYALTY:peg-default',
    });
    expect(walletLedger.credit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        amount: '868.01',
        meta: expect.objectContaining({ pointUsdValue: 0.99999, points: 868.01 }),
      }),
      expect.anything(),
    );
  });

  it('hold snapshots pointUsdValue + points without wallet credit', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    financeConfig.getPointUsdValue.mockResolvedValue(0.5);
    ledgerRepo.findOne.mockResolvedValue(null);

    const row = await svc.creditIdempotent({
      type: CommissionType.TEAM,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 7,
      payoutAmount: REFERRAL_TWD,
      baseAmount: 2000,
      ratePercent: 9,
      idempotencyKey: 'TEAM:hold-peg',
    });

    expect(row.status).toBe(CommissionLedgerStatus.PENDING);
    expect(walletLedger.credit).not.toHaveBeenCalled();
    expect(row.meta).toEqual(
      expect.objectContaining({
        pointUsdValue: 0.5,
        points: 11.16,
        fxRateTwdUsd: FX_USD,
        payoutAmountTwd: REFERRAL_TWD,
        currency: 'PTS',
        payoutHold: true,
      }),
    );
  });

  it('flush reuses held pointUsdValue even if active config changed', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    financeConfig.getPointUsdValue.mockResolvedValue(1);

    ledgerRepo.createQueryBuilder = jest.fn(() => ({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          id: 'p-held',
          type: CommissionType.REFERRAL,
          beneficiaryUserId: 'u1',
          payoutAmount: '180.00',
          status: CommissionLedgerStatus.PENDING,
          walletTxId: null,
          idempotencyKey: 'REFERRAL:flush-peg',
          meta: {
            fxRateTwdUsd: FX_USD,
            pointUsdValue: 0.5,
            points: 11.16,
            payoutAmountTwd: REFERRAL_TWD,
            currency: 'PTS',
          },
        },
      ]),
    }));
    ledgerRepo.manager.transaction.mockImplementation(
      async (fn: (em: unknown) => unknown) => {
        const em = {
          getRepository: () => ({
            findOne: async () => ({
              id: 'p-held',
              type: CommissionType.REFERRAL,
              beneficiaryUserId: 'u1',
              payoutAmount: '180.00',
              status: CommissionLedgerStatus.PENDING,
              walletTxId: null,
              idempotencyKey: 'REFERRAL:flush-peg',
              meta: {
                fxRateTwdUsd: FX_USD,
                pointUsdValue: 0.5,
                points: 11.16,
                payoutAmountTwd: REFERRAL_TWD,
                currency: 'PTS',
              },
            }),
            save: async (x: Record<string, unknown>) => x,
          }),
        };
        walletLedger.credit.mockResolvedValue({ id: 'tx-flush' });
        return fn(em);
      },
    );

    const result = await svc.flushPendingCredits();
    expect(result.flushed).toBe(1);
    expect(walletLedger.credit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '11.16',
        meta: expect.objectContaining({
          flush: true,
          points: 11.16,
          pointUsdValue: 0.5,
        }),
      }),
      expect.anything(),
    );
    expect(financeConfig.getPointUsdValue).not.toHaveBeenCalled();
  });

  it('withdraw inverse: PTS → TWD uses the same peg as credit', () => {
    expect(convertPointsToTwd(5.58, FX_USD, 2, 0.99999)).toBeCloseTo(180, 0);
    expect(convertPointsToTwd(11.16, FX_USD, 2, 0.5)).toBeCloseTo(180, 0);
    expect(convertPointsToTwd(868.01, FX_USD, 2, 0.99999)).toBeCloseTo(
      LOYALTY_TWD,
      0,
    );
  });
});
