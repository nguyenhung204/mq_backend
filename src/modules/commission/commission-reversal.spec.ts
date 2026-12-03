import { randomUUID } from 'crypto';
import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { WalletInsufficientBalanceException } from '../../common/errors/domain.exceptions';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { CommissionLedgerService } from './commission-ledger.service';

type Row = Record<string, any>;

/**
 * Stateful in-memory stand-in for the ledger + wallet. Rows are shared by
 * reference with the "database", while `find` (the unlocked candidate scan) can
 * be served from a stale snapshot to simulate an interleaved writer.
 */
function makeHarness(opts: { available: number; hold?: boolean }) {
  const ledgerRows: Row[] = [];
  const walletTxs: Row[] = [];
  const wallet = { available: opts.available, debits: [] as Row[] };
  const lockedIds: string[] = [];

  const ledgerRepo = {
    find: jest.fn(async ({ where }: any) => {
      const clauses: any[] = Array.isArray(where) ? where : [where];
      return ledgerRows
        .filter((r) =>
          clauses.some(
            (c) =>
              c.sourceOrderId === r.sourceOrderId &&
              (c.type === undefined || c.type === r.type) &&
              (c.status === undefined || c.status === r.status),
          ),
        )
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async ({ where }: any) => {
      if (where.id)
        return ledgerRows.find((r) => r.id === where.id) ?? null;
      if (where.idempotencyKey)
        return (
          ledgerRows.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null
        );
      return null;
    }),
    create: (x: Row) => ({ ...x }),
    save: jest.fn(async (x: Row) => {
      if (!x.id) x.id = randomUUID();
      const i = ledgerRows.findIndex((r) => r.id === x.id);
      if (i >= 0) ledgerRows[i] = x;
      else ledgerRows.push(x);
      return x;
    }),
    manager: {} as any,
    // C1-1 sweep candidates: orders (here only ord-1, REFUNDED = 100%) that still have an active row
    // carrying a source order. Like the SQL it returns a SNAPSHOT.
    query: jest.fn(async () =>
      ledgerRows.some((r) => (r.status === 'CREDITED' || r.status === 'PENDING') && r.sourceOrderId)
        ? [{ id: 'ord-1' }]
        : [],
    ),
  };
  const em = {
    getRepository: (entity: unknown) => {
      if (entity === WalletTransaction) {
        return {
          findOne: async ({ where }: any) =>
            walletTxs.find((t) => t.id === where.id) ?? null,
        };
      }
      return {
        ...ledgerRepo,
        findOne: async (o: any) => {
          if (o.lock?.mode === 'pessimistic_write' && o.where.id)
            lockedIds.push(o.where.id);
          return ledgerRepo.findOne(o);
        },
      };
    },
  };
  ledgerRepo.manager = {
    transaction: jest.fn(async (fn: any) => fn(em)),
    // C1-1: the refund target is read from the order (REFUNDED = 100%).
    getRepository: () => ({
      findOne: async () => ({
        id: 'ord-1', status: 'REFUNDED', total: '1000.00', subtotal: '1000.00', buyerId: 'buyer-1',
        salesEligibleAt: null, salesEligibleBeforeRefundAt: null,
      }),
    }),
    query: jest.fn(async () => [{ cents: '0' }]),
  };

  const walletLedger = {
    credit: jest.fn(async (input: Row) => {
      wallet.available += Number(input.amount);
      const tx = {
        id: `wtx-${walletTxs.length + 1}`,
        amount: Number(input.amount).toFixed(2),
        meta: input.meta,
      };
      walletTxs.push(tx);
      return tx;
    }),
    debitAvailable: jest.fn(async (input: Row) => {
      if (wallet.available < Number(input.amount))
        throw new WalletInsufficientBalanceException();
      wallet.available -= Number(input.amount);
      wallet.debits.push(input);
      return { id: `debit-${wallet.debits.length}` };
    }),
  };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const fx = {
    getLatestRates: jest.fn().mockResolvedValue({ rates: { TWD: 1, USD: 0.031 } }),
  };
  const svc = new CommissionLedgerService(
    ledgerRepo as never,
    walletLedger as never,
    notify as never,
    audit as never,
    fx as never,
    { getPointUsdValue: jest.fn().mockResolvedValue(0.99999) } as never,
  );
  return { svc, ledgerRows, walletTxs, wallet, walletLedger, notify, audit, lockedIds, ledgerRepo };
}

describe('commission reversal (M1, R1)', () => {
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  afterAll(() => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
  });

  const credit = (
    h: ReturnType<typeof makeHarness>,
    type = CommissionType.REFERRAL,
    key = 'REFERRAL:ord-1',
  ) =>
    h.svc.creditIdempotent({
      type,
      beneficiaryUserId: 'u1',
      beneficiaryRank: 5,
      payoutAmount: 1000,
      baseAmount: 10000,
      ratePercent: 10,
      idempotencyKey: key,
      sourceOrderId: 'ord-1',
    });

  describe('M1 exact points', () => {
    it.each([
      CommissionType.REFERRAL,
      CommissionType.TEAM,
      CommissionType.GLOBAL,
    ])('%s: 1000 TWD @0.031 credits 31 PTS and reversal debits 31, not 1000', async (type) => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      const row = await credit(h, type, `${type}:ord-1`);
      expect(h.wallet.available).toBeCloseTo(31, 2);

      const rev = await h.svc.reverseBySourceOrderIdempotent('ord-1', type);

      expect(h.walletLedger.debitAvailable).toHaveBeenCalledTimes(1);
      expect(h.walletLedger.debitAvailable.mock.calls[0][0].amount).toBe('31.00');
      expect(h.wallet.available).toBeCloseTo(0, 2);
      expect(rev?.status).toBe(CommissionLedgerStatus.VOID);
      expect(rev?.walletTxId).toBe('debit-1');
      expect(h.ledgerRows.find((r) => r.id === row.id)?.status).toBe(
        CommissionLedgerStatus.VOID,
      );
    });

    it('uses credited points even if the FX rate / point value changed since', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await credit(h);
      h.walletTxs.length = 0; // force the ledger meta.points fallback
      (h as any).ledgerRows[0].walletTxId = 'gone';
      const fx = (h.svc as any).fxService.getLatestRates as jest.Mock;
      fx.mockResolvedValue({ rates: { TWD: 1, USD: 0.5 } });
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.debitAvailable.mock.calls[0][0].amount).toBe('31.00');
    });

    it('CL14: the credit wallet-tx amount wins over a diverging ledger meta.points', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await credit(h);
      (h as any).ledgerRows[0].meta = { ...(h as any).ledgerRows[0].meta, points: 99, currency: 'PTS' };
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.debitAvailable.mock.calls[0][0].amount).toBe('31.00');
    });

    it('CL15: a CREDITED row without a wallet tx id is never debited', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 50 });
      await credit(h);
      (h as any).ledgerRows[0].walletTxId = null;
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.debitAvailable).not.toHaveBeenCalled();
    });

    it('is idempotent: second reversal debits nothing more', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await credit(h);
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      const again = await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(again).toBeNull();
      expect(h.walletLedger.debitAvailable).toHaveBeenCalledTimes(1);
    });

    it('shortfall fails closed: no debit, no negative, row stays CREDITED + pending flag, audited, admins notified', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      const row = await credit(h);
      h.wallet.available = 10; // beneficiary already spent 21 of 31
      const rev = await h.svc.reverseBySourceOrderIdempotent('ord-1');

      expect(rev).toBeNull();
      expect(h.wallet.available).toBe(10);
      expect(h.wallet.debits).toHaveLength(0);
      const stored = h.ledgerRows.find((r) => r.id === row.id)!;
      expect(stored.status).toBe(CommissionLedgerStatus.CREDITED);
      expect(stored.meta.reversalPending).toBe(true);
      expect(stored.meta.reversalPendingReason).toBe('insufficient_available_balance');
      expect(h.audit.error).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'commission.reversal.failed', resourceId: row.id }),
      );
      expect(h.notify.toPayoutStaff).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        NotificationType.COMMISSION_JOB_FAILED,
        expect.anything(),
      );
      expect(h.ledgerRows.some((r) => String(r.idempotencyKey).startsWith('REVERSE:'))).toBe(false);
    });

    it('retry after the balance recovers completes the reversal and clears the pending flag', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      const row = await credit(h);
      h.wallet.available = 10;
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      h.wallet.available = 31;
      const rev = await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(rev?.status).toBe(CommissionLedgerStatus.VOID);
      expect(h.wallet.available).toBe(0);
      const stored = h.ledgerRows.find((r) => r.id === row.id)!;
      expect(stored.status).toBe(CommissionLedgerStatus.VOID);
      expect(stored.meta.reversalPending).toBeUndefined();
    });

    it('unknown credited points fails closed instead of debiting the TWD amount', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 5000 });
      await credit(h);
      const stored = h.ledgerRows[0];
      stored.meta = {};
      h.walletTxs.length = 0;
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.debitAvailable).not.toHaveBeenCalled();
      expect(stored.status).toBe(CommissionLedgerStatus.CREDITED);
      expect(stored.meta.reversalPendingReason).toBe('credited_points_unknown');
    });

    it('a bonus below one point is never credited and has nothing to reverse (MQ-03)', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await h.svc.creditIdempotent({
        type: CommissionType.REFERRAL,
        beneficiaryUserId: 'u1',
        beneficiaryRank: 5,
        payoutAmount: 0.01,
        baseAmount: 1,
        ratePercent: 1,
        idempotencyKey: 'REFERRAL:ord-1',
        sourceOrderId: 'ord-1',
      });
      const rev = await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.credit).not.toHaveBeenCalled();
      expect(h.walletLedger.debitAvailable).not.toHaveBeenCalled();
      expect(rev).toBeNull();
      expect(h.ledgerRows[0]).toMatchObject({ status: CommissionLedgerStatus.VOID, payoutAmount: '0.00', meta: { voidReason: 'below_one_point' } });
    });
  });

  describe('M1 retry sweep (ORDER_REFUNDED fires once)', () => {
    // the sweep reads its candidates through ledger.query (served by the harness)
    const withSweepQb = (_h: ReturnType<typeof makeHarness>) => undefined;

    const failedAudits = (h: ReturnType<typeof makeHarness>) =>
      h.audit.error.mock.calls
        .map((c: any[]) => c[0])
        .filter((a: any) => a.action === 'commission.reversal.failed');

    it('N28: a changed shortfall reason on retry is audited once more, the same reason is not', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await credit(h);
      h.wallet.available = 10;
      await h.svc.reverseBySourceOrderIdempotent('ord-1'); // parked: insufficient_available_balance
      withSweepQb(h);
      await h.svc.retryPendingReversals();
      expect(failedAudits(h)).toHaveLength(1); // same reason: silent
      // reason changes: the credit tx and ledger points become unreadable
      h.walletTxs.length = 0;
      h.ledgerRows[0].walletTxId = 'gone';
      delete h.ledgerRows[0].meta.points;
      await h.svc.retryPendingReversals();
      const audits = failedAudits(h);
      expect(audits).toHaveLength(2);
      expect(audits[1]).toMatchObject({ reason: 'credited_points_unknown', meta: expect.objectContaining({ retry: true }) });
      await h.svc.retryPendingReversals();
      expect(failedAudits(h)).toHaveLength(2);
    });

    describe('unexpected errors on retry (N26, N29, stale meta)', () => {
      const parked = async () => {
        process.env.COMMISSION_PAYOUT_HOLD = 'false';
        const h = makeHarness({ available: 0 });
        await credit(h);
        h.wallet.available = 10;
        await h.svc.reverseBySourceOrderIdempotent('ord-1');
        withSweepQb(h);
        h.audit.error.mockClear();
        h.wallet.available = 100; // enough, but the debit blows up
        return h;
      };

      it('persists reversalRetryError and audits once per distinct (normalised) error', async () => {
        const h = await parked();
        h.walletLedger.debitAvailable.mockRejectedValue(new Error('deadlock detected pid 4711'));
        await h.svc.retryPendingReversals();
        expect(failedAudits(h)).toHaveLength(1);
        expect(h.ledgerRows[0].meta.reversalRetryError).toBe('deadlock detected pid #'); // N29
        h.walletLedger.debitAvailable.mockRejectedValue(new Error('deadlock detected pid 9999'));
        await h.svc.retryPendingReversals();
        expect(failedAudits(h)).toHaveLength(1); // N26: same error text once numbers are normalised
        h.walletLedger.debitAvailable.mockRejectedValue(new Error('connection reset'));
        await h.svc.retryPendingReversals();
        expect(failedAudits(h)).toHaveLength(2);
        expect(h.ledgerRows[0].meta.reversalRetryError).toBe('connection reset');
      });

      it('does not overwrite concurrent meta with the pre-lock snapshot', async () => {
        const h = await parked();
        const live = h.ledgerRows[0];
        h.walletLedger.debitAvailable.mockImplementationOnce(async () => {
          // a concurrent writer updates the row after the sweep read its snapshot
          live.meta = { ...live.meta, reversalAttempts: 99, concurrent: true };
          throw new Error('boom');
        });
        await h.svc.retryPendingReversals();
        expect(live.meta.reversalAttempts).toBe(99);
        expect(live.meta.concurrent).toBe(true);
        expect(live.meta.reversalPending).toBe(true);
        expect(live.meta.reversalRetryError).toBe('boom');
      });

      it('N6: a reversal that succeeded concurrently is not marked or audited as failed', async () => {
        const h = await parked();
        const live = h.ledgerRows[0];
        h.walletLedger.debitAvailable.mockImplementationOnce(async () => {
          // a concurrent worker completed the reversal after our failure point
          live.status = CommissionLedgerStatus.VOID;
          live.meta = { ...live.meta };
          delete live.meta.reversalPending;
          throw new Error('late failure');
        });
        await h.svc.retryPendingReversals();
        expect(live.meta.reversalRetryError).toBeUndefined();
        expect(failedAudits(h)).toHaveLength(0);
      });

      it('R38: the dedupe write re-reads the row with pessimistic_write', async () => {
        const h = await parked();
        h.walletLedger.debitAvailable.mockRejectedValueOnce(new Error('boom'));
        const before = h.lockedIds.length;
        await h.svc.retryPendingReversals();
        // one lock for the reversal attempt, one for the marker write
        expect(h.lockedIds.length - before).toBe(2);
      });

      it('R39: if the lock transaction itself throws, the failure is audited exactly once', async () => {
        const h = await parked();
        h.ledgerRepo.manager.transaction.mockRejectedValue(new Error('db down'));
        await h.svc.retryPendingReversals();
        expect(failedAudits(h)).toHaveLength(1);
        expect(failedAudits(h)[0]).toMatchObject({ reason: 'db down', meta: { retry: true } });
      });

      it('R41: errors differing only by a UUID dedupe', async () => {
        const h = await parked();
        h.walletLedger.debitAvailable.mockRejectedValue(new Error('row 3f2b8c1e-5d6a-4b7c-8e9f-0a1b2c3d4e5f locked'));
        await h.svc.retryPendingReversals();
        h.walletLedger.debitAvailable.mockRejectedValue(new Error('row aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee locked'));
        await h.svc.retryPendingReversals();
        expect(failedAudits(h)).toHaveLength(1);
        expect(h.ledgerRows[0].meta.reversalRetryError).toBe('row <id> locked');
      });

      it('R42: stored error text is capped at 200 chars and a long identical prefix dedupes', async () => {
        const h = await parked();
        h.walletLedger.debitAvailable.mockRejectedValue(new Error(`${'x'.repeat(300)}A`));
        await h.svc.retryPendingReversals();
        expect(h.ledgerRows[0].meta.reversalRetryError.length).toBeLessThanOrEqual(200);
        h.walletLedger.debitAvailable.mockRejectedValue(new Error(`${'x'.repeat(300)}B`));
        await h.svc.retryPendingReversals();
        expect(failedAudits(h)).toHaveLength(1);
      });

      it('parking again for a balance shortfall replaces the stale error marker', async () => {
        const h = await parked();
        h.walletLedger.debitAvailable.mockRejectedValueOnce(new Error('boom'));
        await h.svc.retryPendingReversals();
        expect(h.ledgerRows[0].meta.reversalRetryError).toBe('boom');
        h.walletLedger.debitAvailable.mockRejectedValueOnce(new WalletInsufficientBalanceException());
        await h.svc.retryPendingReversals();
        expect(h.ledgerRows[0].meta.reversalPending).toBe(true);
        expect(h.ledgerRows[0].meta.reversalRetryError).toBeUndefined();
      });

      it('a later successful reversal clears the stale error marker', async () => {
        const h = await parked();
        h.walletLedger.debitAvailable.mockRejectedValueOnce(new Error('boom'));
        await h.svc.retryPendingReversals();
        expect(h.ledgerRows[0].meta.reversalRetryError).toBe('boom');
        await h.svc.retryPendingReversals(); // debit works now
        expect(h.ledgerRows[0].status).toBe(CommissionLedgerStatus.VOID);
        expect(h.ledgerRows[0].meta.reversalRetryError).toBeUndefined();
      });
    });

    it('hourly retries of a still-stuck row do not add audit rows (retention-exempt action)', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await credit(h);
      h.wallet.available = 10;
      await h.svc.reverseBySourceOrderIdempotent('ord-1'); // parks it, audits once
      withSweepQb(h);
      const failed = () =>
        h.audit.error.mock.calls.filter(
          (c: any[]) => c[0].action === 'commission.reversal.failed',
        ).length;
      expect(failed()).toBe(1);
      for (let i = 0; i < 24; i++) await h.svc.retryPendingReversals();
      expect(failed()).toBe(1);
      expect(h.ledgerRows[0].meta.reversalAttempts).toBe(25); // still counted on the row
    });

    it('a parked reversal completes once the balance recovers, without a new refund event', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      const row = await credit(h);
      h.wallet.available = 10;
      await h.svc.reverseBySourceOrderIdempotent('ord-1'); // parks it
      withSweepQb(h);

      await expect(h.svc.retryPendingReversals()).resolves.toEqual({ retried: 1, reversed: 0 });
      expect(h.wallet.available).toBe(10);
      expect(h.notify.toPayoutStaff).toHaveBeenCalledTimes(1); // only the first failure notifies

      h.wallet.available = 31;
      await expect(h.svc.retryPendingReversals()).resolves.toEqual({ retried: 1, reversed: 1 });
      expect(h.wallet.available).toBe(0);
      expect(h.ledgerRows.find((r) => r.id === row.id)!.status).toBe(
        CommissionLedgerStatus.VOID,
      );
      await expect(h.svc.retryPendingReversals()).resolves.toEqual({ retried: 0, reversed: 0 });
    });
  });

  describe('R1 lock + re-read', () => {
    it('PENDING snapshot but row was flushed to CREDITED meanwhile: reversal sees CREDITED under lock and debits (no VOID over CREDITED)', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const h = makeHarness({ available: 0 });
      const row = await credit(h); // PENDING
      expect(row.status).toBe(CommissionLedgerStatus.PENDING);
      // flush wins the race: after the candidate scan, before the reversal tx
      const origFind = h.ledgerRepo.find.getMockImplementation()!;
      h.ledgerRepo.find.mockImplementationOnce(async (a: any) => {
        const snap = await origFind(a);
        process.env.COMMISSION_PAYOUT_HOLD = 'false';
        await h.svc.flushPendingCredits();
        return snap;
      });
      // flush needs a query builder
      (h.ledgerRepo as any).createQueryBuilder = () => {
        const qb: any = {
          where: () => qb,
          andWhere: () => qb,
          orderBy: () => qb,
          take: () => qb,
          getMany: async () => h.ledgerRows.filter((r) => r.status === 'PENDING' && !r.walletTxId),
        };
        return qb;
      };
      const rev = await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.credit).toHaveBeenCalledTimes(1);
      expect(h.walletLedger.debitAvailable).toHaveBeenCalledTimes(1);
      expect(h.wallet.available).toBeCloseTo(0, 2);
      expect(rev?.status).toBe(CommissionLedgerStatus.VOID);
    });

    it('CREDITED snapshot but row already reversed by a concurrent worker: no second debit', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const h = makeHarness({ available: 0 });
      await credit(h);
      const origFind = h.ledgerRepo.find.getMockImplementation()!;
      h.ledgerRepo.find.mockImplementationOnce(async (a: any) => {
        const snap = await origFind(a);
        await h.svc.reverseBySourceOrderIdempotent('ord-1'); // other worker finishes first
        return snap;
      });
      await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(h.walletLedger.debitAvailable).toHaveBeenCalledTimes(1);
      expect(h.wallet.available).toBeCloseTo(0, 2);
    });

    const flushQb = (h: ReturnType<typeof makeHarness>, snapshot: Row[]) => {
      (h.ledgerRepo as any).createQueryBuilder = () => {
        const qb: any = {
          where: () => qb,
          andWhere: () => qb,
          orderBy: () => qb,
          take: () => qb,
          getMany: async () => snapshot,
        };
        return qb;
      };
    };

    it('CL02: flush takes the row lock before crediting', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const h = makeHarness({ available: 0 });
      const row = await credit(h);
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      flushQb(h, [{ ...row }]);
      await h.svc.flushPendingCredits();
      expect(h.walletLedger.credit).toHaveBeenCalledTimes(1);
      expect(h.lockedIds).toContain(row.id);
    });

    it('CL03: flush with a stale PENDING snapshot of a row a reversal already VOIDed does not credit it', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const h = makeHarness({ available: 0 });
      const row = await credit(h); // PENDING
      const staleSnapshot = { ...row }; // flush scanned this
      await h.svc.reverseBySourceOrderIdempotent('ord-1'); // reversal VOIDs it first
      expect(h.ledgerRows.find((r) => r.id === row.id)!.status).toBe(
        CommissionLedgerStatus.VOID,
      );
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      flushQb(h, [staleSnapshot]);
      const out = await h.svc.flushPendingCredits();
      expect(out.flushed).toBe(0);
      expect(h.walletLedger.credit).not.toHaveBeenCalled();
      expect(h.ledgerRows.find((r) => r.id === row.id)!.status).toBe(
        CommissionLedgerStatus.VOID,
      );
    });

    it('PENDING reversal takes the row lock inside a transaction', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const h = makeHarness({ available: 0 });
      const row = await credit(h);
      const rev = await h.svc.reverseBySourceOrderIdempotent('ord-1');
      expect(rev?.status).toBe(CommissionLedgerStatus.VOID);
      expect(h.lockedIds).toContain(row.id);
      expect(h.walletLedger.debitAvailable).not.toHaveBeenCalled();
    });
  });
});
