import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import { CommissionLedgerService } from './commission-ledger.service';

/** 1 point = 1 TWD: a bonus is cut to whole TWD and exactly that many points are credited. */
describe('Commission payout: 1 point = 1 TWD', () => {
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

  let svc: CommissionLedgerService;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  beforeEach(() => {
    jest.clearAllMocks();
    ledgerRepo.findOne.mockResolvedValue(null);
    svc = new CommissionLedgerService(
      ledgerRepo as never,
      walletLedger as never,
      notify as never,
      audit as never,
    );
  });

  afterAll(() => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
  });

  function mockImmediateCredit() {
    ledgerRepo.manager.transaction.mockImplementation(async (fn: (em: unknown) => unknown) => {
      const em = {
        getRepository: () => ({
          create: (x: unknown) => x,
          save: async (x: Record<string, unknown>) => ({ ...x, id: 'led-credit' }),
        }),
      };
      walletLedger.credit.mockResolvedValue({ id: 'tx-1' });
      return fn(em);
    });
  }

  const pay = (payoutAmount: number, idempotencyKey: string) =>
    svc.creditIdempotent({
      type: CommissionType.REFERRAL,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 5,
      payoutAmount,
      baseAmount: 2000,
      ratePercent: 9,
      idempotencyKey,
    });

  it.each([
    [25.7, 25],
    [180, 180],
    [28_000, 28_000],
  ])('%s TWD credits %s points', async (twd, points) => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    mockImmediateCredit();

    await pay(twd, `REFERRAL:${twd}`);

    expect(walletLedger.credit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: points.toFixed(2),
        meta: expect.objectContaining({ currency: 'PTS', payoutAmountTwd: points, points }),
      }),
      expect.anything(),
    );
  });

  it('a held row keeps points = whole TWD and the cut part as the difference', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';

    const row = await pay(25.7, 'REFERRAL:held');

    expect(row.status).toBe(CommissionLedgerStatus.PENDING);
    expect(row.payoutAmount).toBe('25.00');
    expect(walletLedger.credit).not.toHaveBeenCalled();
    expect(row.meta).toEqual(
      expect.objectContaining({
        points: 25,
        payoutAmountTwd: 25,
        rounding: { formulaTwdCents: 2570, diffTwdCents: 70 },
        payoutHold: true,
      }),
    );
  });

  it('releasing a held row pays its TWD, whatever points an older conversion stored', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    const held = {
      id: 'p-held',
      type: CommissionType.REFERRAL,
      beneficiaryUserId: 'u1',
      payoutAmount: '180.00',
      status: CommissionLedgerStatus.PENDING,
      walletTxId: null,
      idempotencyKey: 'REFERRAL:flush',
      meta: { points: 5, payoutAmountTwd: 180, currency: 'PTS' },
    };
    ledgerRepo.createQueryBuilder = jest.fn(() => ({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([held]),
    }));
    ledgerRepo.manager.transaction.mockImplementation(async (fn: (em: unknown) => unknown) => {
      const em = {
        getRepository: () => ({
          findOne: async () => ({ ...held }),
          save: async (x: Record<string, unknown>) => x,
        }),
      };
      walletLedger.credit.mockResolvedValue({ id: 'tx-flush' });
      return fn(em);
    });

    const result = await svc.flushPendingCredits();

    expect(result.flushed).toBe(1);
    expect(walletLedger.credit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '180.00',
        meta: expect.objectContaining({ flush: true, points: 180 }),
      }),
      expect.anything(),
    );
  });
});
