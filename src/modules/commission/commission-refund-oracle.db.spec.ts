import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { periodKeyForInstant, wallClockSettlement } from './settlement-time';

/**
 * C1-1 TEAM / GLOBAL reversal, checked against an INDEPENDENT BigInt oracle (no code shared with
 * the service): cumulative clawback of one order from a pooled row =
 *   floor(credited_points x min(subtotal, den) x C / (den x total))
 * (den = the row's base for TEAM, the fund GMV for GLOBAL; C = cumulative refunded cents).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission refund reversal TEAM / GLOBAL oracle (real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let svc: CommissionLedgerService;
  let walletLedger: WalletLedgerService;
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  // the order counted 3 days ago: its month / quarter are the ones of that instant
  const ELIGIBLE = new Date(Date.now() - 3 * 86_400_000);
  const wc = wallClockSettlement(ELIGIBLE);
  const MONTH = `${wc.y}-${String(wc.m).padStart(2, '0')}`;
  const QUARTER = periodKeyForInstant(ELIGIBLE);
  const HOUR = 3_600_000;

  beforeAll(async () => {
    ds = await openScratchDb('t_refund_oracle', {
      entities: [CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction],
      synchronize: true,
    });
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
    svc = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      walletLedger,
      notify as never,
      audit as never,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.031 } }) } as never,
      { getPointUsdValue: async () => 0.99999 } as never,
    );
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_refund_oracle');
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
  });

  // ---- fixtures -------------------------------------------------------------------------
  const cents = (s: string) => BigInt(Math.round(Number(s) * 100));
  const money = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;

  async function mkOrder(buyerId: string, subtotal: string, total: string, o: { status?: string; eligible?: Date | null; before?: Date | null } = {}) {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id, code: `O${id.slice(0, 8)}`, buyerId, shopId: randomUUID(), status: o.status ?? 'DELIVERED',
      subtotal, shippingFee: money(cents(total) - cents(subtotal)), total,
      paymentMethod: 'BANK_TRANSFER', shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
      salesEligibleAt: o.eligible === undefined ? ELIGIBLE : o.eligible,
      salesEligibleBeforeRefundAt: o.before ?? null,
    } as never);
    return id;
  }
  const complete = (orderId: string, amount: string) =>
    ds.getRepository(RmaRequest).insert({
      id: randomUUID(), orderId, buyerId: randomUUID(), shopId: randomUUID(), status: 'COMPLETED', reason: 'r',
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: amount,
    } as never);
  const markRefunded = async (orderId: string, at: Date) => {
    await ds.query(`UPDATE orders SET status='REFUNDED', sales_eligible_before_refund_at = sales_eligible_at, sales_eligible_at = NULL WHERE id=$1`, [orderId]);
    await ds.getRepository(OrderStatusHistory).insert({ orderId, fromStatus: 'DELIVERED', toStatus: 'REFUNDED', createdAt: at } as never);
  };
  const team = (user: string, buyer: string, pv: number, payout: number, key = `TEAM:${MONTH}:${user}:leaf:${buyer}`) =>
    svc.creditIdempotent({
      type: CommissionType.TEAM, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: payout, baseAmount: pv,
      ratePercent: 5, idempotencyKey: key, branchRootUserId: buyer, periodYearMonth: MONTH,
      meta: { leafUserId: buyer },
    });
  const global = (user: string, gmv: number, payout: number) =>
    svc.creditIdempotent({
      type: CommissionType.GLOBAL, beneficiaryUserId: user, beneficiaryRank: 6, payoutAmount: payout, baseAmount: gmv * 0.02,
      ratePercent: 2, idempotencyKey: `GLOBAL:${QUARTER}:T6:${user}`, periodYearMonth: QUARTER,
      meta: { tier: 6, gmv, fundAmount: gmv * 0.02 },
    });
  const credited = async (user: string) =>
    cents(
      (await ds.getRepository(WalletTransaction).find({ where: { userId: user } })).find((t) => !(t.meta as any)?.reversal)!.amount,
    );
  const debited = async (user: string) =>
    (await ds.getRepository(WalletTransaction).find({ where: { userId: user } }))
      .filter((t) => (t.meta as any)?.reversal === true)
      .reduce((a, t) => a + cents(t.amount), 0n);
  const balance = async (u: string) => Number((await ds.getRepository(Wallet).findOneOrFail({ where: { userId: u } })).availableBalance);
  // the ORIGINAL row (reverse rows are VOID audit rows of the same user and type)
  const rowOf = (user: string, type: CommissionType) =>
    ds
      .getRepository(CommissionLedger)
      .createQueryBuilder('c')
      .where('c.beneficiary_user_id = :user AND c.type = :type', { user, type })
      .andWhere(`c.idempotency_key NOT LIKE 'REVERSE:%'`)
      .getOneOrFail();

  /** independent oracle: cumulative points (hundredths) clawed back from a pooled row */
  const oraclePts = (p: bigint, subtotal: bigint, den: bigint, c: bigint, total: bigint) => {
    const num = subtotal < den ? subtotal : den;
    const cc = c > total ? total : c;
    return (p * num * cc) / (den * total);
  };
  const oracleTwd = (gross: bigint, subtotal: bigint, den: bigint, c: bigint, total: bigint) => {
    const num = subtotal < den ? subtotal : den;
    const cc = c > total ? total : c;
    return (gross * num * cc) / (den * total);
  };

  // ---- TEAM -------------------------------------------------------------------------------
  it('TEAM, full refund: each upline row loses exactly its share of the order; the row stays CREDITED (other orders of the month remain)', async () => {
    const buyer = randomUUID();
    const [u1, u2] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00', '1050.00');
    await team(u1, buyer, 3000, 150);
    await team(u2, buyer, 3000, 60);
    await markRefunded(o, new Date(Date.now() + HOUR)); // refunded after the period job ran (rows exist)
    await complete(o, '1050.00');
    await svc.reconcileRefundForOrder(o);
    await svc.reconcileRefundForOrder(o); // replay
    for (const [u, payout] of [[u1, 15000n], [u2, 6000n]] as const) {
      const p = await credited(u);
      const want = oraclePts(p, 100000n, 300000n, 105000n, 105000n);
      expect(await debited(u)).toBe(want);
      expect(want).toBeLessThanOrEqual(p);
      const row = await rowOf(u, CommissionType.TEAM);
      expect(row.status).toBe(CommissionLedgerStatus.CREDITED);
      expect(cents(row.payoutAmount)).toBe(payout - oracleTwd(payout, 100000n, 300000n, 105000n, 105000n));
    }
    expect(Number(await balance(u1))).toBeGreaterThan(0);
  });

  it('TEAM, repeated partial refunds: every stage equals the cumulative oracle, never above the row payout; replays change nothing', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o = await mkOrder(buyer, '999.00', '1000.00');
    await team(u, buyer, 2997, 123.45);
    const p = await credited(u);
    let c = 0n;
    for (const part of ['111.11', '222.22', '0.01', '333.33', '333.33']) {
      await complete(o, part);
      c += cents(part);
      await svc.reconcileRefundForOrder(o);
      await svc.reconcileRefundForOrder(o);
      expect(await debited(u)).toBe(oraclePts(p, 99900n, 299700n, c, 100000n));
      expect(await debited(u)).toBeLessThanOrEqual(p);
      const row = await rowOf(u, CommissionType.TEAM);
      expect(cents(row.payoutAmount)).toBe(12345n - oracleTwd(12345n, 99900n, 299700n, c, 100000n));
    }
    expect(c).toBe(100000n);
  });

  it('two orders of the same buyer and month share one TEAM row: clawbacks add up to at most the credited points', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00', '1000.00');
    const o2 = await mkOrder(buyer, '2000.00', '2000.00');
    await team(u, buyer, 3000, 90);
    const p = await credited(u);
    await complete(o1, '1000.00');
    await complete(o2, '2000.00');
    await markRefunded(o1, new Date(Date.now() + HOUR));
    await markRefunded(o2, new Date(Date.now() + HOUR));
    await Promise.all([svc.reconcileRefundForOrder(o1), svc.reconcileRefundForOrder(o2), svc.reconcileRefundForOrder(o1)]);
    const want = oraclePts(p, 100000n, 300000n, 100000n, 100000n) + oraclePts(p, 200000n, 300000n, 200000n, 200000n);
    expect(await debited(u)).toBe(want);
    expect(want).toBeLessThanOrEqual(p);
    const row = await rowOf(u, CommissionType.TEAM);
    expect(cents(row.payoutAmount)).toBeGreaterThanOrEqual(0n);
    // the row is exhausted only by the sum of both shares
    expect(row.status === CommissionLedgerStatus.VOID || cents(row.payoutAmount) === 0n || cents(row.payoutAmount) < 100n).toBe(true);
  });

  it('inconsistent data (orders of the buyer add up to more than the row base) still never claws back more than was credited', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '800.00', '800.00');
    const o2 = await mkOrder(buyer, '800.00', '800.00');
    await team(u, buyer, 1000, 50); // base says 1000 although two 800 orders were refunded
    const p = await credited(u);
    await walletLedger.credit({ userId: u, amount: money(p * 3n), reason: WalletTxReason.ADJUST }); // the wallet could pay more: only the cap stops it
    for (const o of [o1, o2]) {
      await complete(o, '800.00');
      await markRefunded(o, new Date(Date.now() + HOUR));
    }
    await svc.reconcileRefundForOrder(o1);
    await svc.reconcileRefundForOrder(o2);
    expect(await debited(u)).toBe(p); // 0.8p + the 0.2p the cap leaves; never 1.6p
    expect(await balance(u)).toBe(Number(money(p * 3n)));
  });

  it('refund BEFORE the period job: a full refund skips rows created after it; a partial refund is not netted by the job so it applies', async () => {
    const buyer = randomUUID();
    const [u1, u2] = [randomUUID(), randomUUID()];
    const full = await mkOrder(buyer, '1000.00', '1000.00');
    await markRefunded(full, new Date(Date.now() - HOUR)); // refunded an hour ago, rows are created now
    await complete(full, '1000.00');
    await team(u1, buyer, 3000, 90, `TEAM:${MONTH}:${u1}:leaf:${buyer}`);
    const r = await svc.reconcileRefundForOrder(full);
    expect(r.reversed).toBe(0);
    expect(await debited(u1)).toBe(0n);
    expect((await rowOf(u1, CommissionType.TEAM)).payoutAmount).toBe('90.00');

    const buyer2 = randomUUID();
    const part = await mkOrder(buyer2, '1000.00', '1000.00');
    await complete(part, '400.00'); // partial refund completed before the job; order stays DELIVERED
    await team(u2, buyer2, 1000, 90, `TEAM:${MONTH}:${u2}:leaf:${buyer2}`);
    const p = await credited(u2);
    await svc.reconcileRefundForOrder(part);
    expect(await debited(u2)).toBe(oraclePts(p, 100000n, 100000n, 40000n, 100000n));
  });

  // The realistic order of events: the partial refund completes inside the 7-day window, BEFORE the
  // order is eligible and before any TEAM / GLOBAL row exists; the period job creates the rows later.
  it.each([['false'], ['true']])(
    'partial refund first, period-job rows later (COMMISSION_PAYOUT_HOLD=%s): the sweep still claws the share back',
    async (hold) => {
      process.env.COMMISSION_PAYOUT_HOLD = hold;
      const buyer = randomUUID();
      const [ut, ug] = [randomUUID(), randomUUID()];
      const o = await mkOrder(buyer, '1000.00', '1000.00', { eligible: null });
      await complete(o, '400.00');
      // refund-time trigger: no attribution, no rows yet
      const early = await svc.reconcileRefundForOrder(o);
      expect(early).toMatchObject({ rows: 0, reversed: 0 });
      expect((await ds.query('SELECT commission_refund_applied_cents AS c FROM orders WHERE id=$1', [o]))[0].c).toBe('40000');
      // the order becomes eligible, then the monthly / quarterly jobs create their rows
      await ds.query('UPDATE orders SET sales_eligible_at = $2 WHERE id = $1', [o, ELIGIBLE]);
      await team(ut, buyer, 3000, 150);
      await global(ug, 1_000_000, 400);
      const sweep = await svc.retryPendingReversals();
      expect(sweep.reversed).toBe(2);
      await svc.retryPendingReversals(); // nothing left, no double clawback
      const t = await rowOf(ut, CommissionType.TEAM);
      const g = await rowOf(ug, CommissionType.GLOBAL);
      expect(cents(t.payoutAmount)).toBe(15000n - oracleTwd(15000n, 100000n, 300000n, 40000n, 100000n));
      expect(cents(g.payoutAmount)).toBe(40000n - oracleTwd(40000n, 100000n, 100000000n, 40000n, 100000n));
      if (hold === 'false') {
        expect(await debited(ut)).toBe(oraclePts(await credited(ut), 100000n, 300000n, 40000n, 100000n));
        expect(await debited(ug)).toBe(oraclePts(await credited(ug), 100000n, 100000000n, 40000n, 100000n));
      } else {
        expect(await ds.getRepository(Wallet).count()).toBe(0);
      }
    },
  );

  it('PENDING (held) TEAM row: the TWD amount is reduced by the oracle, nothing touches the wallet', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    const buyer = randomUUID();
    const u = randomUUID();
    const o = await mkOrder(buyer, '1000.00', '1000.00');
    await team(u, buyer, 4000, 200);
    await complete(o, '300.00');
    await svc.reconcileRefundForOrder(o);
    let row = await rowOf(u, CommissionType.TEAM);
    expect(row.status).toBe(CommissionLedgerStatus.PENDING);
    expect(cents(row.payoutAmount)).toBe(20000n - oracleTwd(20000n, 100000n, 400000n, 30000n, 100000n));
    await complete(o, '700.00');
    await svc.reconcileRefundForOrder(o);
    row = await rowOf(u, CommissionType.TEAM);
    expect(cents(row.payoutAmount)).toBe(20000n - oracleTwd(20000n, 100000n, 400000n, 100000n, 100000n));
    expect(await ds.getRepository(Wallet).count()).toBe(0);
  });

  it('wallet shortfall on a TEAM clawback fails closed (nothing debited, marker not advanced), the sweep finishes it exactly once after a top-up', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o = await mkOrder(buyer, '1000.00', '1000.00');
    await team(u, buyer, 2000, 100);
    const p = await credited(u);
    await walletLedger.debitAvailable({ userId: u, amount: money(p), reason: WalletTxReason.ADJUST }); // spent everything
    await complete(o, '1000.00');
    const r = await svc.reconcileRefundForOrder(o);
    expect(r.parked).toBe(1);
    expect(await debited(u)).toBe(0n);
    expect(await balance(u)).toBe(0);
    expect((await ds.query('SELECT commission_refund_applied_cents AS c FROM orders WHERE id=$1', [o]))[0].c).toBe('0');
    await walletLedger.credit({ userId: u, amount: money(p), reason: WalletTxReason.ADJUST });
    expect((await svc.retryPendingReversals()).reversed).toBe(1);
    await svc.retryPendingReversals();
    expect(await debited(u)).toBe(oraclePts(p, 100000n, 200000n, 100000n, 100000n));
    expect((await ds.query('SELECT commission_refund_applied_cents AS c FROM orders WHERE id=$1', [o]))[0].c).toBe('100000');
    expect(await balance(u)).toBeGreaterThanOrEqual(0);
  });

  it('concurrent triggers (approve twice / confirm + force) debit a TEAM row once', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o = await mkOrder(buyer, '1000.00', '1000.00');
    await team(u, buyer, 1500, 80);
    const p = await credited(u);
    await complete(o, '250.00');
    await Promise.all([1, 2, 3, 4, 5].map(() => svc.reconcileRefundForOrder(o)));
    expect(await debited(u)).toBe(oraclePts(p, 100000n, 150000n, 25000n, 100000n));
  });

  // ---- GLOBAL -----------------------------------------------------------------------------
  it('GLOBAL: every recipient loses share x subtotal / fund GMV x refunded/total; repeated partials track the oracle', async () => {
    const buyer = randomUUID();
    const rec = [randomUUID(), randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '5000.00', '5200.00');
    const gmv = 1_000_000;
    for (const r of rec) await global(r, gmv, 333.33);
    const ps = await Promise.all(rec.map(credited));
    let c = 0n;
    for (const part of ['1300.00', '2600.00', '1300.00']) {
      await complete(o, part);
      c += cents(part);
      await svc.reconcileRefundForOrder(o);
      await svc.reconcileRefundForOrder(o);
      for (const [i, r] of rec.entries()) {
        const want = oraclePts(ps[i], 500000n, 100000000n, c, 520000n);
        expect(await debited(r)).toBe(want);
        expect(want).toBeLessThanOrEqual(ps[i]);
        expect((await rowOf(r, CommissionType.GLOBAL)).status).toBe(CommissionLedgerStatus.CREDITED);
      }
    }
    expect(c).toBe(520000n);
  });

  it('GLOBAL / TEAM rows of other buyers, other months and other quarters are never touched', async () => {
    const buyer = randomUUID();
    const [other, u, g] = [randomUUID(), randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00', '1000.00');
    await team(u, other, 3000, 90); // another buyer's leaf row
    await ds.query(`UPDATE commission_ledger SET period_year_month = '1999-01' WHERE beneficiary_user_id = $1`, [u]);
    await svc.creditIdempotent({
      type: CommissionType.GLOBAL, beneficiaryUserId: g, beneficiaryRank: 6, payoutAmount: 10, baseAmount: 1, ratePercent: 2,
      idempotencyKey: `GLOBAL:1999Q1:T6:${g}`, periodYearMonth: '1999Q1', meta: { gmv: 1_000_000 },
    });
    await complete(o, '1000.00');
    await markRefunded(o, new Date(Date.now() + HOUR));
    const r = await svc.reconcileRefundForOrder(o);
    expect(r.reversed).toBe(0);
    expect(await debited(u)).toBe(0n);
    expect(await debited(g)).toBe(0n);
  });

  it('an order refunded before the C1 migration (no remembered period) never touches TEAM / GLOBAL rows', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o = await mkOrder(buyer, '1000.00', '1000.00', { status: 'REFUNDED', eligible: null, before: null });
    await team(u, buyer, 1000, 50);
    const r = await svc.reconcileRefundForOrder(o);
    expect(r.reversed).toBe(0);
    expect(await debited(u)).toBe(0n);
  });
});
