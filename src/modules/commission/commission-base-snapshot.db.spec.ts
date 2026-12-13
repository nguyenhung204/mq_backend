import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { CommissionType } from '../../common/constants/commission.constants';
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
import { recordBaseOrders } from './base-orders';
import { allocateEvenlyMoney, evenWholeShare, mulFloorMoney, wholeSharesOfSum } from './money-alloc';
import { seeded } from '../../common/testing/refund-oracle';
import { periodKeyForInstant, wallClockSettlement } from './settlement-time';

/**
 * Round 2 (N1, N2, N4): "was order O counted in row R" is a lookup in the stored base of R's period run
 * (commission_base_orders, meta.baseRunId), never an inference from clocks; the sweep only touches rows of runs
 * that counted the order.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission refund sweep inclusion snapshot (round 2, real DB)', () => {
  jest.setTimeout(240000);
  let ds: DataSource;
  let svc: CommissionLedgerService;
  let walletLedger: WalletLedgerService;
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const ELIGIBLE = new Date(Date.now() - 3 * 86_400_000);
  const wc = wallClockSettlement(ELIGIBLE);
  const MONTH = `${wc.y}-${String(wc.m).padStart(2, '0')}`;
  const HOUR = 3_600_000;

  beforeAll(async () => {
    ds = await openScratchDb('t_base_snapshot', {
      entities: [CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction],
      synchronize: true,
    });
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
    svc = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      walletLedger,
      notify as never,
      audit as never,
    );
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_base_snapshot');
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
  });

  const cents = (s: string) => BigInt(Math.round(Number(s) * 100));
  async function mkOrder(buyerId: string, subtotal: string, o: { status?: string; eligible?: Date | null; before?: Date | null } = {}) {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id, code: `O${id.slice(0, 8)}`, buyerId, shopId: randomUUID(), status: o.status ?? 'DELIVERED',
      subtotal, shippingFee: '0.00', total: subtotal,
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
  const team = (user: string, buyer: string, pv: number, payout: number, meta: Record<string, unknown> = {}) =>
    svc.creditIdempotent({
      type: CommissionType.TEAM, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: payout, baseAmount: pv,
      ratePercent: 5, idempotencyKey: `TEAM:${MONTH}:${user}:leaf:${buyer}`, branchRootUserId: buyer, periodYearMonth: MONTH,
      meta: { leafUserId: buyer, ...meta },
    });
  const credited = async (u: string) =>
    cents((await ds.getRepository(WalletTransaction).find({ where: { userId: u } })).find((t) => !(t.meta as any)?.reversal)!.amount);
  const debited = async (u: string) =>
    (await ds.getRepository(WalletTransaction).find({ where: { userId: u } }))
      .filter((t) => (t.meta as any)?.reversal === true)
      .reduce((a, t) => a + cents(t.amount), 0n);
  // MQ-03: whole units only; a full refund of a row serving just this order takes everything
  const oraclePts = (p: bigint, num: bigint, den: bigint, c: bigint, total: bigint) =>
    num >= den && c >= total ? p : ((p * num * c) / (den * total * 100n)) * 100n;

  const run = async (orders: Array<{ id: string; subtotal: string }>) => {
    const id = await recordBaseOrders(ds.manager, 'MONTH', MONTH, orders);
    expect(id).not.toBeNull();
    return id as string;
  };
  const rowWith = (user: string, buyer: string, pv: number, payout: number, baseRunId: string | null, baseAt?: Date) =>
    team(user, buyer, pv, payout, { ...(baseRunId ? { baseRunId } : {}), ...(baseAt ? { baseAt: baseAt.toISOString() } : {}) });

  it('recordBaseOrders stores exactly the given set once per run and nothing for an empty / unreachable manager', async () => {
    const [a, b] = [await mkOrder(randomUUID(), '10.00'), await mkOrder(randomUUID(), '20.50')];
    const r1 = await run([{ id: a, subtotal: '10.00' }, { id: b, subtotal: '20.50' }]);
    const stored = await ds.query('SELECT order_id, subtotal_cents::text AS c FROM commission_base_orders WHERE run_id = $1 ORDER BY c', [r1]);
    expect(stored.map((r: any) => r.c)).toEqual(['1000', '2050']);
    expect(await recordBaseOrders(undefined, 'MONTH', MONTH, [])).toBeNull();
    expect(await recordBaseOrders({ query: async () => { throw new Error('down'); } } as never, 'MONTH', MONTH, [{ id: a, subtotal: '1.00' }])).toBeNull();
  });

  it('recordBaseOrders is all-or-nothing: a failure in chunk 2 leaves no rows of chunk 1, reports the error, returns null', async () => {
    const orders = Array.from({ length: 1500 }, () => ({ id: randomUUID(), subtotal: '1.00' }));
    let calls = 0;
    const flaky = {
      query: (...a: any[]) => (ds.manager as any).query(...a),
      transaction: (fn: any) =>
        ds.transaction((em) =>
          fn({ query: async (...a: any[]) => { if (++calls === 2) throw new Error('chunk 2 failed'); return (em.query as any)(...a); } }),
        ),
    };
    const errors: unknown[] = [];
    expect(await recordBaseOrders(flaky as never, 'MONTH', MONTH, orders, (e) => errors.push(e))).toBeNull();
    expect(errors).toHaveLength(1);
    expect(await ds.query('SELECT 1 FROM commission_base_orders')).toHaveLength(0);
  });

  it('N1: an order that is NOT in the run\'s stored base is never clawed from that row, whatever the clocks say', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    const o2 = await mkOrder(buyer, '500.00');
    const runId = await run([{ id: o2, subtotal: '500.00' }]); // o1 was already refunded when the base was read
    await rowWith(u, buyer, 500, 25, runId, new Date(Date.now() - HOUR)); // instant taken BEFORE the refund committed
    await markRefunded(o1, new Date());
    await complete(o1, '1000.00');
    await svc.reconcileRefundForOrder(o1);
    await svc.retryPendingReversals();
    expect(await debited(u)).toBe(0n);
  });

  it('N2: an order IN the stored base is clawed even if the refund history stamp (transaction start) is older than the base read', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    const o2 = await mkOrder(buyer, '500.00');
    const runId = await run([{ id: o1, subtotal: '1000.00' }, { id: o2, subtotal: '500.00' }]);
    await rowWith(u, buyer, 1500, 75, runId, new Date());
    await markRefunded(o1, new Date(Date.now() - 5000)); // stamped (tx start) BEFORE the base was read, committed after
    await complete(o1, '1000.00');
    await svc.reconcileRefundForOrder(o1);
    expect(await debited(u)).toBe(oraclePts(await credited(u), 100000n, 150000n, 100000n, 100000n));
  });

  it('the counted subtotal of the snapshot is the numerator (not the order\'s current subtotal)', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    const runId = await run([{ id: o1, subtotal: '600.00' }]); // the job counted 600 of it
    await rowWith(u, buyer, 2000, 3000, runId);
    await complete(o1, '1000.00');
    await markRefunded(o1, new Date());
    await svc.reconcileRefundForOrder(o1);
    expect(await debited(u)).toBe(oraclePts(await credited(u), 60000n, 200000n, 100000n, 100000n));
  });

  it('N4: only rows of runs that counted the order open a transaction; a second sweep opens none', async () => {
    const N = 12; // orders in run X, each with N GLOBAL rows of run X
    const orders: string[] = [];
    for (let i = 0; i < N; i++) orders.push(await mkOrder(randomUUID(), '1000.00'));
    const stranger = await mkOrder(randomUUID(), '1000.00'); // counted only by run Y
    const X = await run(orders.map((id) => ({ id, subtotal: '1000.00' })));
    const Y = await run([{ id: stranger, subtotal: '1000.00' }]);
    const recipients: string[] = [];
    for (let i = 0; i < N; i++) {
      const g = randomUUID();
      recipients.push(g);
      await svc.creditIdempotent({
        type: CommissionType.GLOBAL, beneficiaryUserId: g, beneficiaryRank: 6, payoutAmount: 5000, baseAmount: 20000, ratePercent: 2,
        idempotencyKey: `GLOBAL:X:${g}`, periodYearMonth: periodKeyForInstant(ELIGIBLE),
        meta: { gmv: 2000, baseRunId: X },
      });
    }
    const gy = randomUUID();
    await svc.creditIdempotent({
      type: CommissionType.GLOBAL, beneficiaryUserId: gy, beneficiaryRank: 6, payoutAmount: 5000, baseAmount: 20000, ratePercent: 2,
      idempotencyKey: `GLOBAL:Y:${gy}`, periodYearMonth: periodKeyForInstant(ELIGIBLE), meta: { gmv: 2000, baseRunId: Y },
    });
    for (const o of [...orders, stranger]) await complete(o, '100.00');
    const tx = jest.spyOn((svc as any).ledger.manager, 'transaction');
    await svc.retryPendingReversals();
    // the stranger order reaches only Y's single row; X's orders only X's rows: N*N + 1 reversal transactions
    // (+ the attempt-stamp and marker statements are plain queries); no order opened a transaction on a foreign run
    expect(tx.mock.calls.length).toBe(N * N + 1);
    expect(await debited(gy)).toBeGreaterThan(0n);
    // the candidate rows of the stranger are exactly the one row of the run that counted it
    const ctx = await (svc as any).loadRefundContext(stranger);
    expect((await (svc as any).candidateRows(ctx)).map((r: CommissionLedger) => r.beneficiaryUserId)).toEqual([gy]);
    // a re-queue of everything (e.g. a new row of the run) finds all rows already applied: no transaction, no lock
    await ds.query('UPDATE orders SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL');
    tx.mockClear();
    await svc.retryPendingReversals();
    expect(tx.mock.calls.length).toBe(0);
  });

  // MQ-03 / MQ-12: after any refund a receiver keeps floor(bonus recomputed on the orders that are left), never a unit more.
  // The oracle is plain integer arithmetic: floor(sum(volume left x percent) / 100).
  const balance = async (u: string) =>
    Number((await ds.query('SELECT COALESCE(SUM(available_balance), 0)::text AS b FROM wallets WHERE user_id = $1', [u]))[0].b);
  const ledgerKept = async (u: string) =>
    Number((await ds.query(`SELECT COALESCE(SUM(payout_amount), 0)::text AS k FROM commission_ledger WHERE beneficiary_user_id = $1 AND status IN ('CREDITED','PENDING')`, [u]))[0].k);
  /** one receiver, one TEAM line per leaf, shared out exactly as the monthly job does */
  async function month(leaves: Array<{ percent: number; orders: number[] }>) {
    const u = randomUUID();
    const placed: Array<{ id: string; subtotal: number; leaf: number }> = [];
    const buyers = leaves.map(() => randomUUID());
    for (const [i, l] of leaves.entries()) {
      for (const subtotal of l.orders) placed.push({ id: await mkOrder(buyers[i], `${subtotal}.00`), subtotal, leaf: i });
    }
    const runId = await run(placed.map((o) => ({ id: o.id, subtotal: `${o.subtotal}.00` })));
    const volume = leaves.map((l) => l.orders.reduce((a, b) => a + b, 0));
    const shares = wholeSharesOfSum(leaves.map((l, i) => ({ volume: volume[i], rate: l.percent / 100, deduct: 0 })));
    for (const [i, l] of leaves.entries()) {
      await svc.creditIdempotent({
        type: CommissionType.TEAM, beneficiaryUserId: u, beneficiaryRank: 3, payoutAmount: (volume[i] * l.percent) / 100,
        payableTwd: shares[i], baseAmount: volume[i], ratePercent: l.percent, idempotencyKey: `TEAM:${MONTH}:${u}:leaf:${buyers[i]}`,
        branchRootUserId: buyers[i], periodYearMonth: MONTH, meta: { baseRunId: runId },
      });
    }
    const expected = (gone: Set<string>) =>
      Math.floor(placed.filter((o) => !gone.has(o.id)).reduce((a, o) => a + o.subtotal * leaves[o.leaf].percent, 0) / 100);
    return { u, placed, expected };
  }
  const refundFull = async (o: { id: string; subtotal: number }) => {
    await complete(o.id, `${o.subtotal}.00`);
    await svc.reconcileRefundForOrder(o.id);
  };

  it('a refunded line worth less than one unit still takes back what the sum loses', async () => {
    // 60 x 1% = 0.60 twice: 1.20 -> 1 paid, all of it on one line; without either order 0.60 -> 0
    for (const first of [0, 1]) {
      const m = await month([{ percent: 1, orders: [60] }, { percent: 1, orders: [60] }]);
      expect(await balance(m.u)).toBe(1);
      await refundFull(m.placed[first]);
      expect(await balance(m.u)).toBe(0);
      expect(await ledgerKept(m.u)).toBe(0);
    }
  });

  it.each([false, true])('random months, random refund order: the receiver always holds the recomputed bonus (held=%s)', async (held) => {
    const rnd = seeded(held ? 11 : 7);
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let round = 0; round < 12; round++) {
      process.env.COMMISSION_PAYOUT_HOLD = String(held);
      const m = await month(
        Array.from({ length: int(1, 4) }, () => ({ percent: int(1, 13), orders: Array.from({ length: int(1, 3) }, () => int(20, 5000)) })),
      );
      const gone = new Set<string>();
      for (const o of [...m.placed].sort(() => rnd() - 0.5)) {
        await refundFull(o);
        gone.add(o.id);
        await svc.reconcileRefundForOrder(o.id); // replay
        expect({ round, kept: await ledgerKept(m.u) }).toEqual({ round, kept: m.expected(gone) });
        if (!held) expect({ round, wallet: await balance(m.u) }).toEqual({ round, wallet: m.expected(gone) });
      }
    }
  });

  it('GLOBAL, random funds and refund order: every member keeps the same floor(2% of what is left / members)', async () => {
    const rnd = seeded(23);
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let round = 0; round < 25; round++) {
      const n = int(2, 10);
      const placed: Array<{ id: string; subtotal: number }> = [];
      for (let i = int(2, 5); i > 0; i--) {
        const subtotal = int(100, 90000);
        placed.push({ id: await mkOrder(randomUUID(), `${subtotal}.00`), subtotal });
      }
      const runId = await run(placed.map((o) => ({ id: o.id, subtotal: `${o.subtotal}.00` })));
      const gmv = placed.reduce((a, o) => a + o.subtotal, 0);
      const pool = mulFloorMoney(gmv, 0.02);
      const shares = allocateEvenlyMoney(pool, n);
      const members = Array.from({ length: n }, () => randomUUID());
      for (const [i, m] of members.entries()) {
        await svc.creditIdempotent({
          type: CommissionType.GLOBAL, beneficiaryUserId: m, beneficiaryRank: 6, payoutAmount: shares[i], payableTwd: evenWholeShare(pool, n),
          baseAmount: pool, ratePercent: 2, idempotencyKey: `GLOBAL:${round}:${m}`, periodYearMonth: periodKeyForInstant(ELIGIBLE),
          meta: { gmv, eligible: n, baseRunId: runId },
        });
      }
      let left = gmv;
      for (const o of [...placed].sort(() => rnd() - 0.5)) {
        await refundFull(o);
        left -= o.subtotal;
        const each = Math.floor((left * 2) / (100 * n));
        const held = await Promise.all(members.map(balance));
        expect({ round, n, gmv, left, held }).toEqual({ round, n, gmv, left, held: Array(n).fill(each) });
      }
    }
  });

  it('BUG-020: two C10 of six funds, 2% of 10,000.50, refund 0.50: both keep 600, whatever their ids', async () => {
    for (const swap of [false, true]) {
      const order = await mkOrder(randomUUID(), '10000.50');
      const runId = await run([{ id: order, subtotal: '10000.50' }]);
      const gmv = 10000.5;
      const pool = mulFloorMoney(gmv, 0.02); // 200.01
      const ids = [randomUUID(), randomUUID()].sort();
      const members = swap ? [...ids].reverse() : ids;
      for (const tier of [5, 6, 7, 8, 9, 10]) {
        // as the quarter job: sorted by id, the extra cent of the formula goes to the first one
        const shares = allocateEvenlyMoney(pool, 2);
        for (const [i, m] of [...members].sort().entries()) {
          await svc.creditIdempotent({
            type: CommissionType.GLOBAL, beneficiaryUserId: m, beneficiaryRank: 10, payoutAmount: shares[i],
            payableTwd: evenWholeShare(pool, 2), baseAmount: pool, ratePercent: 2,
            idempotencyKey: `GLOBAL:${swap}:${tier}:${m}`, periodYearMonth: periodKeyForInstant(ELIGIBLE),
            meta: { tier, gmv, fundAmount: pool, eligible: 2, baseRunId: runId },
          });
        }
      }
      expect(await Promise.all(members.map(balance))).toEqual([600, 600]);
      await complete(order, '0.50');
      await svc.reconcileRefundForOrder(order);
      expect({ swap, held: await Promise.all(members.map(balance)) }).toEqual({ swap, held: [600, 600] });
      // a second, bigger refund: 9,000.50 left -> 180.01 a fund -> 90 each, still equal
      await complete(order, '1000.00');
      await svc.reconcileRefundForOrder(order);
      expect({ swap, held: await Promise.all(members.map(balance)) }).toEqual({ swap, held: [540, 540] });
    }
  });

  it('BUG-020: GLOBAL partly refunded at random: everybody of a fund keeps the same floor(2% of net GMV / members)', async () => {
    const rnd = seeded(2020);
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let round = 0; round < 25; round++) {
      const n = int(2, 7);
      const cents = Array.from({ length: int(1, 4) }, () => int(10000, 9000000));
      const placed: Array<{ id: string; cents: number }> = [];
      for (const c of cents) placed.push({ id: await mkOrder(randomUUID(), (c / 100).toFixed(2)), cents: c });
      const runId = await run(placed.map((o) => ({ id: o.id, subtotal: (o.cents / 100).toFixed(2) })));
      const gmvCents = cents.reduce((a, c) => a + c, 0);
      const gmv = gmvCents / 100;
      const pool = mulFloorMoney(gmv, 0.02);
      const members = Array.from({ length: n }, () => randomUUID()).sort();
      const shares = allocateEvenlyMoney(pool, n);
      for (const [i, m] of members.entries()) {
        await svc.creditIdempotent({
          type: CommissionType.GLOBAL, beneficiaryUserId: m, beneficiaryRank: 10, payoutAmount: shares[i], payableTwd: evenWholeShare(pool, n),
          baseAmount: pool, ratePercent: 2, idempotencyKey: `GLOBAL:r${round}:${m}`, periodYearMonth: periodKeyForInstant(ELIGIBLE),
          meta: { gmv, fundAmount: pool, eligible: n, baseRunId: runId },
        });
      }
      let refunded = 0;
      for (const o of placed) {
        const back = int(1, o.cents - 1);
        refunded += back;
        await complete(o.id, (back / 100).toFixed(2));
        await svc.reconcileRefundForOrder(o.id);
        const each = Math.floor(Math.floor(((gmvCents - refunded) * 2) / 100) / (n * 100));
        expect({ round, held: await Promise.all(members.map(balance)) }).toEqual({ round, held: Array(n).fill(each) });
      }
    }
  });

  it('held, partly refunded, released, then refunded again: the wallet ends on the recomputed bonus every time', async () => {
    const rnd = seeded(31);
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let round = 0; round < 8; round++) {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const m = await month(Array.from({ length: 3 }, () => ({ percent: int(1, 13), orders: [int(20, 5000), int(20, 5000)] })));
      const order = [...m.placed].sort(() => rnd() - 0.5);
      const gone = new Set<string>();
      for (const o of order.slice(0, 2)) {
        await refundFull(o);
        gone.add(o.id);
        expect({ round, kept: await ledgerKept(m.u), wallet: await balance(m.u) }).toEqual({ round, kept: m.expected(gone), wallet: 0 });
      }
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      await svc.flushPendingCredits();
      expect({ round, wallet: await balance(m.u) }).toEqual({ round, wallet: m.expected(gone) });
      for (const o of order.slice(2)) {
        await refundFull(o);
        gone.add(o.id);
        expect({ round, wallet: await balance(m.u) }).toEqual({ round, wallet: m.expected(gone) });
      }
      expect(await balance(m.u)).toBe(0);
    }
  });

  it('two refunds of one receiver at the same moment', async () => {
    const rnd = seeded(41);
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let round = 0; round < 10; round++) {
      const m = await month(Array.from({ length: 3 }, () => ({ percent: int(1, 13), orders: [int(20, 5000)] })));
      const two = m.placed.slice(0, 2);
      for (const o of two) await complete(o.id, `${o.subtotal}.00`);
      await Promise.all(two.map((o) => svc.reconcileRefundForOrder(o.id)));
      expect({ round, wallet: await balance(m.u), kept: await ledgerKept(m.u) }).toEqual({
        round,
        wallet: m.expected(new Set(two.map((o) => o.id))),
        kept: m.expected(new Set(two.map((o) => o.id))),
      });
    }
  });
});
