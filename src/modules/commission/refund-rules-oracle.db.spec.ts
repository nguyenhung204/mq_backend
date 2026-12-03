import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { CommissionLedgerStatus, CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import {
  assertMoneyInvariants,
  c100,
  clawCum,
  csvRecords,
  m100,
  parseCsvText,
  seeded,
} from '../../common/testing/refund-oracle';
import { AccountingExportService, ExportPlan, parseRange } from '../accounting-export/accounting-export.service';
import { InMemoryExportLimiter } from '../accounting-export/export-limiter';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Region } from '../regions/entities/region.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { periodKeyForInstant, wallClockSettlement } from './settlement-time';

/**
 * AREA D, refund / clawback rules against an INDEPENDENT BigInt oracle (no production calculation is imported).
 *
 * Sources (spec text, not code):
 *  - .forge/TEST-GUIDE.md C1-b: "commission 310 points, order total 1000, partial refund 400 -> clawback floor(310 x 400 / 1000) = 124;
 *    refund 600 more (total 1000) -> total clawback exactly 310, never more".
 *  - TEST-GUIDE C1-b: TEAM / GLOBAL clawback = row points x order subtotal / row base x refund ratio; held (7 days) refunds lower PENDING.
 *  - TEST-GUIDE section 5: "a partial refund is computed on the order total INCLUDING shipping" (assumption recorded, SPEC AMBIGUOUS).
 *  - TEST-GUIDE E1 (unanswered by the client): a FULL refund after the quarter closed still changes the numbers.
 *  - agent-rules: wallets never negative, every ledger row has a source, ledger net = commission wallet net.
 * Stubs: TWD->USD rate 1 and point value 1, so 1 TWD of commission = exactly 1 point and the hand calculation is readable.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('AREA D refund / clawback oracle (real DB)', () => {
  jest.setTimeout(240000);
  let ds: DataSource;
  let svc: CommissionLedgerService;
  let walletLedger: WalletLedgerService;
  let exporter: AccountingExportService;
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  // eligible 3 days ago: its month / quarter are the ones of that instant
  const ELIGIBLE = new Date(Date.now() - 3 * 86_400_000);
  const wc = wallClockSettlement(ELIGIBLE);
  const MONTH = `${wc.y}-${String(wc.m).padStart(2, '0')}`;
  const QUARTER = periodKeyForInstant(ELIGIBLE);
  const HOUR = 3_600_000;

  beforeAll(async () => {
    ds = await openScratchDb('t_aread_oracle', {
      entities: [CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, User, Region],
      synchronize: true,
    });
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei') ON CONFLICT DO NOTHING`);
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
    svc = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      walletLedger,
      notify as never,
      audit as never,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: 1 } }) } as never,
      { getPointUsdValue: async () => 1 } as never,
    );
    exporter = new AccountingExportService(ds, audit as never, { get: async () => null } as never, new InMemoryExportLimiter());
    exporter.pageSize = 7; // several pages, so keyset paging is part of every cross-check
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_aread_oracle');
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });
  const reset = async (hold = 'false') => {
    process.env.COMMISSION_PAYOUT_HOLD = hold;
    await ds.query(
      'TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions, users CASCADE',
    );
  };

  // ---- fixtures -------------------------------------------------------------------------
  async function mkOrder(buyerId: string, subtotal: string, shipping = '0.00', o: { eligible?: Date } = {}) {
    const id = randomUUID();
    const total = m100(c100(subtotal) + c100(shipping));
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id, code: `O${id.slice(0, 8)}`, buyerId, shopId: randomUUID(), status: 'DELIVERED',
      subtotal, shippingFee: shipping, total,
      paymentMethod: 'BANK_TRANSFER', shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
      salesEligibleAt: o.eligible ?? ELIGIBLE, salesEligibleBeforeRefundAt: null,
    } as never);
    return { id, total, subtotal };
  }
  const completeRma = (orderId: string, amount: string) =>
    ds.getRepository(RmaRequest).insert({
      id: randomUUID(), orderId, buyerId: randomUUID(), shopId: randomUUID(), status: 'COMPLETED', reason: 'r',
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: amount,
    } as never);
  const markRefunded = async (orderId: string, at: Date) => {
    await ds.query(`UPDATE orders SET status='REFUNDED', sales_eligible_before_refund_at = sales_eligible_at, sales_eligible_at = NULL WHERE id=$1`, [orderId]);
    await ds.getRepository(OrderStatusHistory).insert({ orderId, fromStatus: 'DELIVERED', toStatus: 'REFUNDED', createdAt: at } as never);
  };
  const referral = (user: string, buyer: string, orderId: string, twd: number | string, subtotal: number | string) =>
    svc.creditIdempotent({
      type: CommissionType.REFERRAL, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: Number(twd), baseAmount: Number(subtotal),
      ratePercent: 5, idempotencyKey: `REFERRAL:${orderId}`, sourceOrderId: orderId, sourceBuyerId: buyer,
    });
  const team = (user: string, buyer: string, base: number, twd: number) =>
    svc.creditIdempotent({
      type: CommissionType.TEAM, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: twd, baseAmount: base,
      ratePercent: 5, idempotencyKey: `TEAM:${MONTH}:${user}:leaf:${buyer}`, branchRootUserId: buyer, periodYearMonth: MONTH,
      meta: { leafUserId: buyer },
    });
  const global = (user: string, gmv: number, twd: number) =>
    svc.creditIdempotent({
      type: CommissionType.GLOBAL, beneficiaryUserId: user, beneficiaryRank: 6, payoutAmount: twd, baseAmount: gmv * 0.02,
      ratePercent: 2, idempotencyKey: `GLOBAL:${QUARTER}:T6:${user}`, periodYearMonth: QUARTER,
      meta: { tier: 6, gmv, fundAmount: gmv * 0.02 },
    });
  /** cumulative points debited from ONE ledger row (all reverse wallet debits that name it) */
  const debitedOf = async (rowId: string) =>
    BigInt(
      (
        await ds.query(
          `SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::text AS s FROM wallet_transactions WHERE meta->>'reversal' = 'true' AND meta->>'originalLedgerId' = $1`,
          [rowId],
        )
      )[0].s,
    );
  const balance = async (u: string) => c100((await ds.getRepository(Wallet).findOneOrFail({ where: { userId: u } })).availableBalance);
  const row = (id: string) => ds.getRepository(CommissionLedger).findOneOrFail({ where: { id } });
  const applied = async (orderId: string) => BigInt((await ds.query('SELECT commission_refund_applied_cents AS c FROM orders WHERE id=$1', [orderId]))[0].c);

  // ===========================================================================================
  // 1. hand-calculated set (TEST-GUIDE C1-b): 310 points, order 1000 TWD
  // ===========================================================================================
  it('H1 hand calc: 310 pts, total 1000: refund 400 -> 124.00, then 600 -> 310.00 in all; the row ends VOID; replays move nothing', async () => {
    await reset();
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00');
    const r = await referral(u, buyer, o.id, 310, 1000);
    expect(await balance(u)).toBe(31000n); // 1 TWD = 1 point
    await completeRma(o.id, '400.00');
    await svc.reconcileRefundForOrder(o.id);
    await svc.reconcileRefundForOrder(o.id);
    // by hand: 310 x 400 / 1000 = 124
    expect(await debitedOf(r.id)).toBe(12400n);
    expect(await balance(u)).toBe(31000n - 12400n);
    expect((await row(r.id)).status).toBe(CommissionLedgerStatus.CREDITED);
    await completeRma(o.id, '600.00');
    await svc.reconcileRefundForOrder(o.id);
    await svc.reconcileRefundForOrder(o.id);
    // by hand: R_cum = 1000 = T -> exactly 310, the increment is 186
    expect(await debitedOf(r.id)).toBe(31000n);
    expect(await balance(u)).toBe(0n);
    expect((await row(r.id)).status).toBe(CommissionLedgerStatus.VOID);
    await assertMoneyInvariants(ds);
  });

  it('H2 hand calc: three partials 100 / 300 / 600 of a 1000 order = 31.00, 93.00 (cum 124.00), 186.00 (cum 310.00); 333.35 floors 103.3385 to 103', async () => {
    await reset();
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00');
    const r = await referral(u, buyer, o.id, 310, 1000);
    for (const [part, cum] of [['100.00', 3100n], ['300.00', 12400n], ['600.00', 31000n]] as const) {
      await completeRma(o.id, part);
      await svc.reconcileRefundForOrder(o.id);
      expect(await debitedOf(r.id)).toBe(cum);
    }
    const buyer2 = randomUUID();
    const u2 = randomUUID();
    const o2 = await mkOrder(buyer2, '1000.00');
    const r2 = await referral(u2, buyer2, o2.id, 310, 1000);
    await completeRma(o2.id, '333.35');
    await svc.reconcileRefundForOrder(o2.id);
    // by hand: 310 x 33335 / 100000 = 103.3385 -> MQ-03: FLOOR to 103 whole points
    expect(await debitedOf(r2.id)).toBe(10300n);
    await assertMoneyInvariants(ds);
  });

  it('H3 SPEC AMBIGUOUS (known note): shipping 5 on a 100,000 order: refund 40,000 claws back 123 (total-based), the subtotal reading gives 124.00; the rest brings the total to exactly 310.00', async () => {
    await reset();
    // fixture of .forge/E2E-REPORT.md line 89: order 100,000 + shipping 5 = total 100,005, commission 310.00 points
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '100000.00', '5.00');
    expect(o.total).toBe('100005.00');
    const r = await referral(u, buyer, o.id, 310, 100000);
    await completeRma(o.id, '40000.00');
    await svc.reconcileRefundForOrder(o.id);
    const wantTotalBased = clawCum(31000n, 1n, 1n, c100('40000.00'), c100('100005.00'));
    const wantSubtotalBased = clawCum(31000n, 1n, 1n, c100('40000.00'), c100('100000.00'));
    expect(wantTotalBased).toBe(12300n); // 123.99 cut
    expect(wantSubtotalBased).toBe(12400n);
    expect(await debitedOf(r.id)).toBe(wantTotalBased); // current behaviour = the assumption written in TEST-GUIDE
    expect(wantSubtotalBased - wantTotalBased).toBe(100n); // the difference a literal reading would show: 1 point
    await completeRma(o.id, '60005.00');
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(r.id)).toBe(31000n);
    await assertMoneyInvariants(ds);
  });

  it('H4 never more than credited: refunds above the total, RMA rows that over-add, replays and a later REFUNDED status stay at exactly 310', async () => {
    await reset();
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00');
    const r = await referral(u, buyer, o.id, 310, 1000);
    await completeRma(o.id, '700.00');
    await completeRma(o.id, '700.00'); // data error: 1400 refunded on a 1000 order
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(r.id)).toBe(31000n);
    await markRefunded(o.id, new Date(Date.now() + HOUR));
    await svc.reconcileRefundForOrder(o.id);
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(r.id)).toBe(31000n);
    expect(await balance(u)).toBe(0n);
    await assertMoneyInvariants(ds);
  });

  // ===========================================================================================
  // 1b. "never claw back more than C": inconsistent data (the caps are layered, each test targets one layer)
  // ===========================================================================================
  it('X1 cap: two orders of 800 under a TEAM base of 1000, both fully refunded: the row loses exactly what it was credited (1.6 x C is never taken)', async () => {
    await reset();
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o1 = await mkOrder(buyer, '800.00');
    const o2 = await mkOrder(buyer, '800.00');
    const t = await team(u, buyer, 1000, 50);
    await walletLedger.credit({ userId: u, amount: '500.00', reason: WalletTxReason.ADJUST }); // the wallet could pay more: only the cap stops it
    for (const o of [o1, o2]) {
      await completeRma(o.id, '800.00');
      await markRefunded(o.id, new Date(Date.now() + HOUR));
      await svc.reconcileRefundForOrder(o.id);
    }
    expect(await debitedOf(t.id)).toBe(5000n); // C = 50.00 points, not 80.00
    expect(await balance(u)).toBe(50000n);
    await assertMoneyInvariants(ds);
  });

  it('X2 cap: an order of 1500 under a TEAM base of 1000: the share of the order is capped at 100% of the row (partial 750 = half, full = all, never 1.5 x)', async () => {
    await reset();
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1500.00');
    const t = await team(u, buyer, 1000, 80); // 80.00 points
    await completeRma(o.id, '750.00');
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(t.id)).toBe(clawCum(8000n, 100000n, 100000n, c100('750.00'), c100('1500.00'))); // floor(8000 x 1 x 750 / 1500) = 4000
    expect(await debitedOf(t.id)).toBe(4000n);
    await completeRma(o.id, '750.00');
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(t.id)).toBe(8000n);
    await assertMoneyInvariants(ds);
  });

  // ===========================================================================================
  // 2. one order hit by REFERRAL + TEAM + GLOBAL, several partials then the rest, one beneficiary short, one row held
  // ===========================================================================================
  it('M1 mixed order: REFERRAL + TEAM + GLOBAL, a broke beneficiary and a held row, through 4 stages: every stage equals the oracle', async () => {
    await reset();
    const buyer = randomUUID();
    const [uRef, uTeam, uGlobal, uBroke, uHeld] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '5000.00', '100.00'); // total 5100
    const T = c100(o.total);
    const S = c100(o.subtotal);
    const ref = await referral(uRef, buyer, o.id, 250, 5000);
    const tm = await team(uTeam, buyer, 20000, 400); // TEAM base 20,000 PV
    const gl = await global(uGlobal, 2_000_000, 333.33);
    const glBroke = await global(uBroke, 2_000_000, 1000);
    await walletLedger.debitAvailable({ userId: uBroke, amount: '1000.00', reason: WalletTxReason.ADJUST }); // spent every point
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    const held = await team(uHeld, buyer, 20000, 200); // still PENDING (held 7 days)
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    expect(held.status).toBe(CommissionLedgerStatus.PENDING);

    const credited = new Map<string, bigint>([[ref.id, 25000n], [tm.id, 40000n], [gl.id, 33300n], [glBroke.id, 100000n]]);
    const shares: Array<[string, bigint, bigint]> = [
      [ref.id, 1n, 1n],
      [tm.id, S, c100('20000.00')],
      [gl.id, S, c100('2000000.00')],
    ];
    let c = 0n;
    for (const part of ['1000.00', '1700.50', '0.01']) {
      await completeRma(o.id, part);
      c += c100(part);
      await svc.reconcileRefundForOrder(o.id);
      await svc.reconcileRefundForOrder(o.id);
      for (const [id, num, den] of shares) expect(await debitedOf(id)).toBe(clawCum(credited.get(id)!, num, den, c, T));
      // held row: TWD amount drops by the floor of the same ratio, wallet untouched
      const h = await row(held.id);
      const cutTwd = clawCum(c100('200.00'), S, c100('20000.00'), c, T);
      expect(c100(h.payoutAmount)).toBe(c100('200.00') - cutTwd);
      expect(h.status).toBe(CommissionLedgerStatus.PENDING);
      // the broke beneficiary: fails closed, nothing debited, wallet 0, not negative
      expect(await debitedOf(glBroke.id)).toBe(0n);
      expect(await balance(uBroke)).toBe(0n);
      await assertMoneyInvariants(ds);
    }
    // the rest -> REFUNDED
    await markRefunded(o.id, new Date(Date.now() + HOUR));
    await completeRma(o.id, m100(T - c));
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(ref.id)).toBe(25000n); // REFERRAL: everything
    expect(await debitedOf(tm.id)).toBe(clawCum(40000n, S, c100('20000.00'), T, T));
    expect(await debitedOf(gl.id)).toBe(clawCum(33300n, S, c100('2000000.00'), T, T));
    expect((await row(ref.id)).status).toBe(CommissionLedgerStatus.VOID);
    expect((await row(held.id)).status).toBe(CommissionLedgerStatus.PENDING); // TEAM row of the whole month stays (other orders)
    // the first stage owed the broke beneficiary 0 whole points (applied); from the second on they are parked: the sweep still owns it
    expect(await applied(o.id)).toBe(c100('1000.00'));
    // top up the broke one: the sweep catches up exactly once
    await walletLedger.credit({ userId: uBroke, amount: '100.00', reason: WalletTxReason.ADJUST });
    await svc.retryPendingReversals();
    await svc.retryPendingReversals();
    expect(await debitedOf(glBroke.id)).toBe(clawCum(100000n, S, c100('2000000.00'), T, T));
    expect(await applied(o.id)).toBe(T);
    await assertMoneyInvariants(ds);
  });

  // ===========================================================================================
  // 3. E1 characterisation: refund after the quarter is closed / distributed
  // ===========================================================================================
  it('E1 (unanswered by the client, behaviour only recorded): a GLOBAL row of a CLOSED quarter is still clawed back by a partial and then by a full refund', async () => {
    await reset();
    const closed = new Date('2026-08-10T04:00:00.000Z'); // 2026Q3, closed long before the clock of this suite
    const q = periodKeyForInstant(closed);
    expect(q).toBe('2026Q3');
    const [g, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '8000.00', '0.00', { eligible: closed });
    const gl = await svc.creditIdempotent({
      type: CommissionType.GLOBAL, beneficiaryUserId: g, beneficiaryRank: 6, payoutAmount: 500, baseAmount: 20000, ratePercent: 2,
      idempotencyKey: `GLOBAL:${q}:T6:${g}`, periodYearMonth: q, meta: { tier: 6, gmv: 1_000_000, fundAmount: 20000 },
    });
    await completeRma(o.id, '2000.00');
    await svc.reconcileRefundForOrder(o.id);
    const S = c100('8000.00');
    expect(await debitedOf(gl.id)).toBe(clawCum(50000n, S, c100('1000000.00'), c100('2000.00'), S)); // floor(50000 x 8000 x 2000 / (1e6 x 8000)) = 100
    await markRefunded(o.id, new Date(Date.now() + HOUR));
    await svc.reconcileRefundForOrder(o.id);
    expect(await debitedOf(gl.id)).toBe(clawCum(50000n, S, c100('1000000.00'), S, S)); // floor(50000 x 8000/1e6) = 400
    expect(await debitedOf(gl.id)).toBe(400n);
    await assertMoneyInvariants(ds);
  });

  // ===========================================================================================
  // 4. held (7 days) rows: exact TWD oracle, wallet untouched; full refund voids
  // ===========================================================================================
  it('P1 hold: PENDING REFERRAL after 3 partials = G - floor(G x R / T) each stage, full refund VOIDs it, the wallet never moves', async () => {
    await reset('true');
    const [u, buyer] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '999.99', '10.01'); // total 1010.00
    const r = await referral(u, buyer, o.id, '123.45', 999.99);
    expect(r.status).toBe(CommissionLedgerStatus.PENDING);
    const G = c100('123.00'); // MQ-03: held as whole units
    const T = c100('1010.00');
    let c = 0n;
    for (const part of ['101.01', '333.33', '0.01']) {
      await completeRma(o.id, part);
      c += c100(part);
      await svc.reconcileRefundForOrder(o.id);
      expect(c100((await row(r.id)).payoutAmount)).toBe(G - ((G * c) / (T * 100n)) * 100n);
    }
    await completeRma(o.id, m100(T - c));
    await svc.reconcileRefundForOrder(o.id);
    expect((await row(r.id)).status).toBe(CommissionLedgerStatus.VOID);
    expect(await ds.getRepository(Wallet).count()).toBe(0);
    await assertMoneyInvariants(ds);
  });

  // ===========================================================================================
  // 5. ~100 deterministic refunds across REFERRAL / TEAM / GLOBAL + CSV cross-check against the oracle
  // ===========================================================================================
  describe('D100 deterministic dataset (seed 20261123)', () => {
    type Ord = { id: string; buyer: number; sub: bigint; total: bigint; refId: string; r: bigint; queue: bigint[]; full: boolean };
    const NB = 6; // buyers
    const PER = 8; // orders per buyer -> 48 orders
    const events: Array<{ order: number; amount: bigint; full: boolean }> = [];
    const orders: Ord[] = [];
    const teamRows: Array<{ id: string; buyer: number; user: string; p: bigint; den: bigint }> = [];
    const globalRows: Array<{ id: string; user: string; p: bigint; den: bigint }> = [];
    const refRows = new Map<string, { user: string; p: bigint }>();
    let names: Record<string, string> = {};
    let broke: string[] = [];
    const users = { ref: [] as string[], team: [] as string[], glob: [] as string[], buyers: [] as string[] };

    const expectedRows = () => {
      const out = new Map<string, bigint>();
      for (const o of orders) {
        const rr = refRows.get(o.id)!;
        const key = o.refId;
        out.set(key, clawCum(rr.p, 1n, 1n, o.r, o.total));
        for (const t of teamRows) if (t.buyer === o.buyer) out.set(t.id, (out.get(t.id) ?? 0n) + clawCum(t.p, o.sub, t.den, o.r, o.total));
        for (const g of globalRows) out.set(g.id, (out.get(g.id) ?? 0n) + clawCum(g.p, o.sub, g.den, o.r, o.total));
      }
      return out;
    };
    const actualRows = async () => {
      const m = new Map<string, bigint>();
      const rs = (await ds.query(
        `SELECT meta->>'originalLedgerId' AS id, SUM(ROUND(amount * 100))::text AS s FROM wallet_transactions WHERE meta->>'reversal' = 'true' GROUP BY 1`,
      )) as Array<{ id: string; s: string }>;
      for (const r of rs) m.set(r.id, BigInt(r.s));
      return m;
    };
    const isBroke = (id: string) => {
      const userOf = new Map<string, string>();
      for (const [oid, v] of refRows) userOf.set(orders.find((o) => o.id === oid)!.refId, v.user);
      for (const g of globalRows) userOf.set(g.id, g.user);
      for (const t of teamRows) userOf.set(t.id, t.user);
      return broke.includes(userOf.get(id) ?? '');
    };
    let eventCount = 0;

    beforeAll(async () => {
      await reset();
      const rnd = seeded(20261123);
      const pick = (n: number) => Math.floor(rnd() * n);
      names = {};
      users.ref = Array.from({ length: 6 }, () => randomUUID());
      users.team = Array.from({ length: 2 }, () => randomUUID());
      users.glob = Array.from({ length: 3 }, () => randomUUID());
      users.buyers = Array.from({ length: NB }, () => randomUUID());
      broke = [users.ref[5], users.glob[2]];
      const hostile = ['=cmd|calc', '+1+1', '-2+3', '@SUM(A1)', '\tTAB', '\rCR', '-5', 'Plain Name'];
      const all = [...users.ref, ...users.team, ...users.glob];
      for (const [i, id] of all.entries()) {
        names[id] = hostile[i % hostile.length];
        await ds.getRepository(User).insert({
          id, email: `u${i}@mq.test`, passwordHash: 'h', fullName: names[id], roles: [UserRole.SELLER], status: UserStatus.ACTIVE, regionCode: 'TW',
        } as never);
      }
      // orders + REFERRAL rows (credited BEFORE any refund, hold off)
      for (let b = 0; b < NB; b += 1) {
        let sum = 0n;
        const mine: number[] = [];
        for (let k = 0; k < PER; k += 1) {
          const sub = BigInt(200000 + pick(1_800_000)); // 2,000.00 .. 20,000.00 in cents
          const ship = [0n, 500n, 6000n][pick(3)];
          const o = await mkOrder(users.buyers[b], m100(sub), m100(ship));
          const refUser = users.ref[pick(users.ref.length)];
          const p = ((sub * 5n) / 10000n) * 100n; // 5% of the subtotal, whole units (1 TWD = 1 pt)
          const rr = await referral(refUser, users.buyers[b], o.id, m100(p), m100(sub));
          refRows.set(o.id, { user: refUser, p });
          orders.push({ id: o.id, buyer: b, sub, total: sub + ship, refId: rr.id, r: 0n, queue: [], full: false });
          mine.push(orders.length - 1);
          sum += sub;
        }
        // TEAM rows of the buyer's branch: base = the month's volume of the buyer (>= every order)
        for (const tu of users.team) {
          const p = ((sum * 3n) / 10000n) * 100n;
          const t = await team(tu, users.buyers[b], Number(sum) / 100, Number(p) / 100);
          teamRows.push({ id: t.id, buyer: b, user: tu, p, den: sum });
        }
      }
      const gmv = 5_000_000;
      for (const gu of users.glob) {
        const p = c100('1234.00'); // 1234.56 is cut when credited
        const g = await global(gu, gmv, 1234.56);
        globalRows.push({ id: g.id, user: gu, p, den: c100(gmv.toFixed(2)) });
      }
      // two beneficiaries spend everything: their clawbacks fail closed until topped up
      for (const u of broke) {
        const bal = await balance(u);
        await walletLedger.debitAvailable({ userId: u, amount: m100(bal), reason: WalletTxReason.ADJUST });
      }
      // refund plan: 35% end REFUNDED, 20% partials adding up to exactly the total, the rest stay partial
      const split = (budget: bigint, n: number): bigint[] => {
        if (n <= 0 || budget < BigInt(n)) return [];
        const cuts = new Set<bigint>();
        while (cuts.size < n - 1) cuts.add(1n + BigInt(Math.floor(rnd() * Number(budget - 1n))));
        const sorted = [...cuts].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
        const out: bigint[] = [];
        let prev = 0n;
        for (const c of [...sorted, budget]) {
          out.push(c - prev);
          prev = c;
        }
        return out;
      };
      for (const [i, o] of orders.entries()) {
        const x = rnd();
        const stages = 1 + pick(4);
        const kind = x < 0.35 ? 'FULL' : x < 0.55 ? 'SUM' : 'PART';
        const budget = kind === 'SUM' ? o.total : (o.total * BigInt(30 + pick(60))) / 100n; // FULL and PART stay below the total
        const parts = split(budget, kind === 'FULL' ? stages - 1 : stages);
        o.full = kind === 'FULL';
        for (const a of parts) events.push({ order: i, amount: a, full: false });
        if (o.full) events.push({ order: i, amount: 0n, full: true });
      }
      // deterministic interleave of the per-order queues (the order of events of one order is kept)
      const cursor = new Map<number, number>();
      const mine = new Map<number, Array<{ order: number; amount: bigint; full: boolean }>>();
      for (const e of events) mine.set(e.order, [...(mine.get(e.order) ?? []), e]);
      const live = [...mine.keys()];
      const seq: typeof events = [];
      while (live.length) {
        const li = pick(live.length);
        const oi = live[li];
        const c = cursor.get(oi) ?? 0;
        seq.push(mine.get(oi)![c]);
        cursor.set(oi, c + 1);
        if (c + 1 >= mine.get(oi)!.length) live.splice(li, 1);
      }
      events.length = 0;
      events.push(...seq);

      for (const e of events) {
        const o = orders[e.order];
        if (e.full) {
          await markRefunded(o.id, new Date(Date.now() + HOUR));
          await completeRma(o.id, m100(o.total - o.r));
          o.r = o.total;
        } else {
          await completeRma(o.id, m100(e.amount));
          o.r += e.amount;
        }
        await svc.reconcileRefundForOrder(o.id);
        await svc.reconcileRefundForOrder(o.id); // replay
        eventCount += 1;
        // the oracle after EVERY event, for every row; rows of a broke beneficiary stay parked
        const want = expectedRows();
        const got = await actualRows();
        for (const [id, w] of want) {
          if (isBroke(id)) expect(got.get(id) ?? 0n).toBe(0n);
          else expect({ id, d: got.get(id) ?? 0n }).toEqual({ id, d: w });
        }
      }
      // top up the broke ones, the hourly sweep finishes exactly once
      for (const u of broke) await walletLedger.credit({ userId: u, amount: '99999.00', reason: WalletTxReason.ADJUST });
      for (let i = 0; i < 8; i += 1) if ((await svc.retryPendingReversals(1000)).reversed === 0) break;
    });

    it('size: >= 100 refund events over REFERRAL, TEAM and GLOBAL rows', () => {
      expect(eventCount).toBeGreaterThanOrEqual(100);
      expect(events.filter((e) => e.full).length).toBeGreaterThan(5);
      expect(events.filter((e) => !e.full).length).toBeGreaterThan(40);
    });

    it('after the sweep every row equals the cumulative oracle exactly, never above its credit, markers = refunded', async () => {
      const want = expectedRows();
      const got = await actualRows();
      for (const [id, w] of want) expect({ id, d: got.get(id) ?? 0n }).toEqual({ id, d: w });
      // not vacuous: the broke beneficiaries really had clawbacks waiting, and they were paid by the sweep
      expect([...want].filter(([id, w]) => isBroke(id) && w > 0n).length).toBeGreaterThan(5);
      for (const [id, d] of got) {
        const credited = BigInt((await ds.query(`SELECT ROUND((meta->>'points')::numeric * 100)::text AS p FROM commission_ledger WHERE id=$1`, [id]))[0].p);
        expect(d).toBeLessThanOrEqual(credited);
      }
      for (const o of orders) if (o.r > 0n) expect(await applied(o.id)).toBe(o.r);
      // rows with a full refund of a REFERRAL are VOID, partial ones stay CREDITED
      for (const o of orders) {
        const st = (await row(o.refId)).status;
        expect(st).toBe(o.r >= o.total ? CommissionLedgerStatus.VOID : CommissionLedgerStatus.CREDITED);
      }
    });

    it('invariants: ledger net = wallet net per user, no negative wallet, no duplicate, every row has a source', async () => {
      await assertMoneyInvariants(ds);
      // TEAM / GLOBAL rows also carry their period and branch
      expect(await ds.query(`SELECT id FROM commission_ledger WHERE type='TEAM' AND (branch_root_user_id IS NULL OR period_year_month IS NULL)`)).toEqual([]);
      expect(await ds.query(`SELECT id FROM commission_ledger WHERE type='GLOBAL' AND period_year_month IS NULL`)).toEqual([]);
    });

    const exportAll = async (plan: ExportPlan) => {
      const { chunks, filename } = await exporter.open(plan, { id: randomUUID(), email: 'a@mq.test', roles: [UserRole.SUPER_ADMIN] } as never);
      const parts: string[] = [];
      for await (const c of chunks) parts.push(c);
      return { filename, rows: parseCsvText(parts.join('')) };
    };
    // from 30 days ago to Taipei TOMORROW: a run that crosses midnight cannot drop a row
    const range = () =>
      parseRange(
        new Date(Date.now() + 8 * HOUR - 30 * 86_400_000).toISOString().slice(0, 10),
        new Date(Date.now() + 8 * HOUR + 86_400_000).toISOString().slice(0, 10),
      );

    it('CSV commission-ledger: BOM/CRLF/+08:00, per-row reversals equal the oracle, TOTAL lines equal credits minus clawbacks', async () => {
      const { filename, rows } = await exportAll(exporter.commissionLedgerPlan(range(), {}));
      expect(filename).toMatch(/^commission-ledger_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
      const recs = csvRecords(rows);
      expect(rows[0]).toEqual(expect.arrayContaining(['movement_id', 'movement_at_taipei', 'movement_at_utc', 'wallet_points', 'wallet_twd', 'gross_twd', 'original_ledger_id']));
      const data = recs.filter((r) => !r.movement_id.startsWith('TOTAL'));
      for (const r of data) {
        expect(r.movement_at_taipei).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+08:00$/);
        // same instant, +8h
        expect(Date.parse(r.movement_at_taipei) - Date.parse(r.movement_at_utc)).toBe(0);
        expect(new Date(Date.parse(r.movement_at_utc) + 8 * HOUR).toISOString().replace('Z', '+08:00')).toBe(r.movement_at_taipei);
      }
      // per original row: sum of REVERSAL wallet_points = oracle (negative)
      const want = expectedRows();
      const byOrig = new Map<string, bigint>();
      for (const r of data.filter((x) => x.movement === 'REVERSAL')) byOrig.set(r.original_ledger_id, (byOrig.get(r.original_ledger_id) ?? 0n) + c100(r.wallet_points));
      for (const [id, w] of want) expect({ id, v: byOrig.get(id) ?? 0n }).toEqual({ id, v: -w });
      // oracle totals: credits = sum of every credited point, reversals = -sum(oracle)
      const credits = [...refRows.values()].reduce((a, v) => a + v.p, 0n) + teamRows.reduce((a, t) => a + t.p, 0n) + globalRows.reduce((a, g) => a + g.p, 0n);
      const claw = [...want.values()].reduce((a, v) => a + v, 0n);
      const tot = (name: string) => recs.find((r) => r.movement_id.startsWith(`TOTAL ${name} `))!;
      expect(c100(tot('CREDIT').wallet_points)).toBe(credits);
      expect(c100(tot('REVERSAL').wallet_points)).toBe(-claw);
      const net = recs.find((r) => r.movement_id.startsWith('TOTAL WALLET NET'))!;
      expect(c100(net.wallet_points)).toBe(credits - claw);
      expect(c100(net.wallet_twd)).toBe(credits - claw); // 1 TWD = 1 point in this suite
      expect(Number(/rows=(\d+)/.exec(net.movement_id)![1])).toBe(data.length);
      // the file agrees with the wallet itself (same net)
      const [{ n }] = await ds.query(
        `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN ROUND(amount*100) ELSE -ROUND(amount*100) END),0)::text AS n FROM wallet_transactions WHERE reason IN ('REFERRAL','TEAM','GLOBAL')`,
      );
      expect(BigInt(n)).toBe(credits - claw);
    });

    it('CSV wallet-transactions: signed points, per direction/reason TOTAL lines equal the oracle, NET equals the wallet sum', async () => {
      const { rows } = await exportAll(exporter.walletTransactionsPlan(range(), {}));
      expect(rows[0]).toEqual(expect.arrayContaining(['tx_id', 'created_taipei', 'created_utc', 'user_id', 'direction', 'reason', 'amount_signed', 'unit']));
      const recs = csvRecords(rows);
      const data = recs.filter((r) => !r.tx_id.startsWith('TOTAL'));
      for (const r of data) {
        expect(r.created_taipei).toMatch(/\+08:00$/);
        expect(r.unit).toBe('PTS');
        expect(r.direction === 'OUT' ? c100(r.amount_signed) < 0n : c100(r.amount_signed) > 0n).toBe(true);
      }
      const want = expectedRows();
      const typeOf = new Map<string, string>();
      for (const o of orders) typeOf.set(o.refId, 'REFERRAL');
      for (const t of teamRows) typeOf.set(t.id, 'TEAM');
      for (const g of globalRows) typeOf.set(g.id, 'GLOBAL');
      const clawBy: Record<string, bigint> = { REFERRAL: 0n, TEAM: 0n, GLOBAL: 0n };
      for (const [id, v] of want) clawBy[typeOf.get(id)!] += v;
      const creditBy: Record<string, bigint> = {
        REFERRAL: [...refRows.values()].reduce((a, v) => a + v.p, 0n),
        TEAM: teamRows.reduce((a, t) => a + t.p, 0n),
        GLOBAL: globalRows.reduce((a, g) => a + g.p, 0n),
      };
      const line = (dir: string, reason: string) => recs.find((r) => r.tx_id.startsWith(`TOTAL ${dir} ${reason} `))!;
      for (const k of ['REFERRAL', 'TEAM', 'GLOBAL']) {
        expect(c100(line('IN', k).amount_signed)).toBe(creditBy[k]);
        expect(c100(line('OUT', k).amount_signed)).toBe(-clawBy[k]);
      }
      const net = recs.find((r) => r.tx_id.startsWith('TOTAL NET'))!;
      const [{ n }] = await ds.query(`SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN ROUND(amount*100) ELSE -ROUND(amount*100) END),0)::text AS n FROM wallet_transactions`);
      expect(c100(net.amount_signed)).toBe(BigInt(n));
      expect(data.reduce((a, r) => a + c100(r.amount_signed), 0n)).toBe(BigInt(n));
      expect(Number(/rows=(\d+)/.exec(net.tx_id)![1])).toBe(data.length);
    });

    it('CSV formula injection (= + - @ TAB CR): hostile names are neutralised with a leading apostrophe in the commission and wallet files, a plain "-5" and a normal name are left alone', async () => {
      for (const plan of [exporter.commissionLedgerPlan(range(), {}), exporter.walletTransactionsPlan(range(), {})]) {
        const { rows } = await exportAll(plan);
        const recs = csvRecords(rows);
        const col = plan.kind === 'commission_ledger' ? 'beneficiary_name' : 'user_name';
        const seen = new Set<string>();
        for (const r of recs) {
          if (!r[col]) continue;
          seen.add(r[col]);
          expect(/^[=+@\t\r]/.test(r[col])).toBe(false); // nothing a spreadsheet would evaluate
          expect(/^-(?!\d+(\.\d+)?$)/.test(r[col])).toBe(false);
        }
        expect([...seen]).toEqual(
          expect.arrayContaining(["'=cmd|calc", "'+1+1", "'-2+3", "'@SUM(A1)", "'\tTAB", "'\rCR", '-5', 'Plain Name']),
        );
      }
    });
  });
});
