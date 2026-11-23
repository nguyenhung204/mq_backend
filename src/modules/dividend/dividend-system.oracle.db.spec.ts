import 'reflect-metadata';
import { ErrorCode } from '../../common/errors/error-codes';
import { clearRates, diffSnapshot, mkAccount, readSettlement, seedEntries, seedOrders, seedRates, seedTaxOn, SeedOrder } from '../../common/testing/dividend-oracle-db';
import { oracleDividend, OInput, OEntry, ORate, oraclePointsCents, textToCents } from '../../common/testing/dividend-oracle';
import { DividendSettlementKit, KIT_FX, KIT_PEG, openDividendSettlementDb, Q3 } from '../../common/testing/dividend-settlement-kit';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { DividendAutoCreditJob } from './dividend-auto-credit.job';

/**
 * Area C (system-wide test): dividend rules against an INDEPENDENT BigInt oracle (common/testing/dividend-oracle.ts, written from the
 * spec text). Every scenario keeps its hand-computed numbers in the comments and asserts them against the oracle first, then asserts
 * the real report + settlement against the oracle. Real Postgres (TEST_DB_URL). Kit clock: 2026-11-15, window 0 => 2026Q3 is locked.
 * Customer questions still open (Q1, Q11, Q14, E1, E5, D3, C3b): the tests only RECORD what the code does today.
 */
const URL = process.env.TEST_DB_URL;
const FX = String(KIT_FX);
const PEG = String(KIT_PEG);
const NO_REFUNDS: SeedOrder['refunds'] = [];

const TWD = (n: number): bigint => BigInt(n) * 100n; // whole TWD -> cents
const order = (totalCents: bigint, eligibleAt: string | null, o: Partial<SeedOrder> = {}): SeedOrder => ({
  totalCents,
  shipCents: 0n,
  status: 'DELIVERED',
  eligibleAt,
  refunds: NO_REFUNDS,
  ...o,
});

(URL ? describe : describe.skip)('dividend system oracle (real Postgres)', () => {
  jest.setTimeout(240000);
  let kit: DividendSettlementKit;
  let job: DividendAutoCreditJob;
  const ADMIN = { id: '00000000-0000-4000-8000-000000000999' } as unknown as AuthUser;

  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_sys_div_a');
    job = new DividendAutoCreditJob(kit.service, kit.audit);
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
    await clearRates(kit);
    (kit.settings as unknown as { invalidate: () => void }).invalidate();
  });
  afterEach(async () => {
    await kit.setSwitch(null); // the switch goes back to OFF (default) whatever the scenario did
  });

  /** oracle input of a quarter from the raw seeds */
  const input = (quarter: string, orders: SeedOrder[], rates: ORate[], entries: OEntry[], taxBps = 0n, lockWindowDays: number | null = 0): OInput => ({
    quarter,
    orders,
    rates,
    entries,
    taxBps,
    lockWindowDays,
  });
  const sortedIv = (a: Array<{ bps: bigint | number; baseCents: bigint | number; poolCents: bigint | number }>) =>
    a.map((i) => `${i.bps}:${i.baseCents}:${i.poolCents}`).sort();
  const reportIv = (r: Array<{ rateBps: number; salesBaseCents: number; poolCents: number }>) => r.map((i) => ({ bps: i.rateBps, baseCents: i.salesBaseCents, poolCents: i.poolCents }));

  /** the real report must agree with the oracle on the pool, the sales base and every rate interval */
  async function expectReport(quarter: string, want: ReturnType<typeof oracleDividend>) {
    const r = await kit.report.report(quarter);
    expect(BigInt(r.totals.poolCents)).toBe(want.poolCents);
    expect(BigInt(r.totals.salesBaseCents)).toBe(want.salesBaseCents);
    expect(BigInt(r.remainder.cents)).toBe(want.remainderCents);
    expect(r.totals.totalSlots).toBe(Number(want.totalSlots));
    expect(sortedIv(reportIv(r.byRateInterval))).toEqual(sortedIv(want.intervals));
    expect(r.byAccount.map((a) => `${a.userId}:${a.shareNtd}`).sort()).toEqual([...want.shareNtd].map(([u, n]) => `${u}:${n}`).sort());
    return r;
  }
  /** settle the quarter (switch on) and compare the stored snapshot with the oracle */
  async function settleAndCompare(quarter: string, want: ReturnType<typeof oracleDividend>) {
    await kit.setSwitch(true);
    const res = await kit.service.runQuarter(quarter);
    const got = await readSettlement(kit, quarter);
    expect(got).not.toBeNull();
    expect(diffSnapshot(want, got!)).toBe('');
    return { res, got: got! };
  }
  const walletCents = async (userId: string): Promise<bigint> =>
    textToCents((await kit.ds.query(`SELECT available_balance::text AS b FROM wallets WHERE user_id = $1`, [userId]))[0].b);
  const dividendTxCount = async (): Promise<number> => Number((await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallet_transactions WHERE reason = 'DIVIDEND'`))[0].n);

  describe('C1 rate by effective day (spec 2.3, 5: "Doi ty le giua quy")', () => {
    it('the rate is chosen by the Taipei day of the order: first/last instant of a day, the later row wins a tie, other quarters are out', async () => {
      const rates: ORate[] = [
        { bps: 1200n, effective: '2026-08-15' },
        { bps: 800n, effective: '2026-09-01' }, // superseded: same date, lower seq
        { bps: 1500n, effective: '2026-09-01' },
      ];
      await seedRates(kit, rates);
      const orders = [
        order(TWD(10000), '2026-06-30T16:00:00.000Z'), // 07-01 00:00 Taipei = first instant of Q3, default 10%
        order(TWD(20000), '2026-08-14T15:59:59.999Z'), // 08-14 23:59:59.999 Taipei: still 10%
        order(TWD(30000), '2026-08-14T16:00:00.000Z'), // 08-15 00:00 Taipei: 12%
        order(TWD(40000), '2026-08-31T15:59:00.000Z'), // 08-31 23:59 Taipei: 12%
        order(TWD(50000), '2026-08-31T16:00:00.000Z'), // 09-01 00:00 Taipei: 15% (seq 3 beats 8%)
        order(TWD(60000), '2026-09-30T15:59:59.999Z'), // last ms of Q3: 15%
        order(TWD(70000), '2026-09-30T16:00:00.000Z'), // first instant of Q4: out
        order(TWD(80000), '2026-06-30T15:59:59.999Z'), // last ms of Q2: out
      ];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [
        { n: 10, quarter: Q3, slots: 7, expiresAt: null },
        { n: 11, quarter: Q3, slots: 5, expiresAt: null },
        { n: 12, quarter: Q3, slots: 1, expiresAt: null },
      ]);
      for (const n of [10, 11, 12]) await kit.mkUser(n);
      const want = oracleDividend(input(Q3, orders, rates, entries));
      // hand: 10% on 30,000 TWD = 3,000 ; 12% on 70,000 = 8,400 ; 15% on 110,000 = 16,500 ; pool = 27,900 TWD = 2,790,000 cents
      expect(want.poolCents).toBe(2_790_000n);
      expect(want.salesBaseCents).toBe(TWD(210000));
      // hand: 7/13 -> 15,023.07 ; 5/13 -> 10,730.77 ; 1/13 -> 2,146.15 => 15,023 + 10,730 + 2,146 = 27,899 NTD, remainder 1 NTD = 100 cents
      expect([...want.shareNtd.values()].sort()).toEqual([2146n, 10730n, 15023n].sort());
      expect(want.remainderCents).toBe(100n);
      const r = await expectReport(Q3, want);
      expect(r.byRateInterval.map((i) => [i.from, i.to, i.rateBps])).toEqual([
        ['2026-07-01', '2026-08-14', 1000],
        ['2026-08-15', '2026-08-31', 1200],
        ['2026-09-01', '2026-09-30', 1500],
      ]);
      const { res } = await settleAndCompare(Q3, want);
      expect(res).toMatchObject({ outcome: 'COMPLETED', credited: 3, errors: 0, pending: 0 });
    });

    it('a rate effective on the quarter first day applies to the whole quarter; a rate effective after the quarter changes nothing', async () => {
      const rates: ORate[] = [
        { bps: 2000n, effective: '2026-07-01' },
        { bps: 500n, effective: '2026-10-01' },
      ];
      await seedRates(kit, rates);
      const orders = [order(TWD(1000), '2026-07-01T00:00:00.000Z'), order(TWD(3000), '2026-09-30T10:00:00.000Z')];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [{ n: 10, quarter: Q3, slots: 1, expiresAt: null }]);
      await kit.mkUser(10);
      const want = oracleDividend(input(Q3, orders, rates, entries));
      expect(want.poolCents).toBe(TWD(800)); // hand: 4,000 TWD x 20% = 800 TWD
      await expectReport(Q3, want);
      await settleAndCompare(Q3, want);
    });

    it('sub-cent amounts are floored PER INTERVAL, then summed (not once on the total): 2 cents, not 3', async () => {
      const rates: ORate[] = [{ bps: 1200n, effective: '2026-08-01' }];
      await seedRates(kit, rates);
      const orders = [
        ...[1, 2, 3].map((d) => order(5n, `2026-07-0${d}T04:00:00.000Z`)), // 15 cents at 10% = 1.5 -> 1
        ...[1, 2, 3].map((d) => order(5n, `2026-08-0${d}T04:00:00.000Z`)), // 15 cents at 12% = 1.8 -> 1
      ];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [{ n: 10, quarter: Q3, slots: 1, expiresAt: null }]);
      await kit.mkUser(10);
      const want = oracleDividend(input(Q3, orders, rates, entries));
      expect(want.poolCents).toBe(2n); // hand: floor(1.5) + floor(1.8) = 2 ; floor(3.3) would be 3
      expect(want.remainderCents).toBe(2n); // share = floor(2 cents / 100) = 0 NTD, the 2 cents are the remainder line
      await expectReport(Q3, want);
      const { got } = await settleAndCompare(Q3, want);
      expect([...got.items.values()]).toEqual([expect.objectContaining({ cents: 0n, status: 'SKIPPED_ZERO' })]);
      expect(await dividendTxCount()).toBe(0);
    });
  });

  describe('C2/C3 sales base: price after discount - shipping - completed partial refunds; cancelled / returned out', () => {
    it('hand numbers: discount, shipping, two partial refunds, refund above the base (clamped at 0), open/closed refunds, excluded statuses', async () => {
      const orders: SeedOrder[] = [
        // subtotal 1,100 - discount 100 + shipping 60 = total 1,060 ; base = 1,060 - 60 = 1,000 TWD = 100,000 cents
        order(TWD(1060), '2026-08-10T04:00:00.000Z', { shipCents: TWD(60), discountCents: TWD(100) }),
        // 500.00 - 20.00 shipping - 100.25 - 49.75 completed refunds = 330.00 = 33,000 cents
        order(TWD(500), '2026-08-10T04:00:00.000Z', {
          shipCents: TWD(20),
          refunds: [
            { cents: 10025n, status: 'COMPLETED', changedAt: '2026-08-20T04:00:00.000Z' },
            { cents: 4975n, status: 'COMPLETED', changedAt: '2026-08-21T04:00:00.000Z' },
          ],
        }),
        // 100 - 30 - refund 100 < 0 -> 0 (never negative)
        order(TWD(100), '2026-08-10T04:00:00.000Z', { shipCents: TWD(30), refunds: [{ cents: TWD(100), status: 'COMPLETED', changedAt: '2026-08-20T04:00:00.000Z' }] }),
        // 300.00 ; a requested / closed refund took nothing ; a refund COMPLETED after the lock is not applied (frozen) = 30,000 cents
        order(TWD(300), '2026-08-10T04:00:00.000Z', {
          refunds: [
            { cents: TWD(300), status: 'REFUND_PENDING', changedAt: '2026-08-20T04:00:00.000Z' },
            { cents: TWD(300), status: 'CLOSED', changedAt: '2026-08-20T04:00:00.000Z' },
            { cents: 20000n, status: 'COMPLETED', changedAt: '2026-10-20T04:00:00.000Z' },
          ],
        }),
        order(TWD(999), '2026-08-10T04:00:00.000Z', { status: 'CANCELLED' }),
        order(TWD(999), '2026-08-10T04:00:00.000Z', { status: 'REFUNDED' }),
        order(TWD(999), '2026-08-10T04:00:00.000Z', { status: 'REFUND_APPROVED' }), // refund pending: only counted in `excluded`
        order(TWD(999), '2026-08-10T04:00:00.000Z', { status: 'PAID' }),
        order(TWD(999), '2026-08-10T04:00:00.000Z', { status: 'SHIPPED' }),
        order(TWD(999), null), // not sales-eligible yet
      ];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [
        { n: 10, quarter: Q3, slots: 1, expiresAt: null },
        { n: 11, quarter: Q3, slots: 2, expiresAt: null },
      ]);
      await kit.mkUser(10);
      await kit.mkUser(11);
      const want = oracleDividend(input(Q3, orders, [], entries));
      expect(want.salesBaseCents).toBe(163_000n); // hand: 100,000 + 33,000 + 0 + 30,000
      expect(want.poolCents).toBe(16_300n); // 10%
      // hand: 1/3 -> 54.33 -> 54 ; 2/3 -> 108.67 -> 108 ; remainder 16,300 - 16,200 = 100 cents
      expect([...want.shareNtd.values()].sort()).toEqual([108n, 54n]);
      expect(want.remainderCents).toBe(100n);
      const r = await expectReport(Q3, want);
      expect(r.excluded.pendingRefundOrders).toBe(1);
      expect(r.refundsAfterLock).toMatchObject({ refundCents: 20000, appliedToPool: false, orderCount: 1 });
      await settleAndCompare(Q3, want);
    });

    it('tax OFF: nothing is taken out; tax ON before the lock: floor(base x 10000 / 10500) PER ORDER (109,053 not 109,054) frozen into the snapshot', async () => {
      await seedTaxOn(kit, 5, '2026-01-01T00:00:00.000Z');
      const orders: SeedOrder[] = [
        order(TWD(1050), '2026-08-10T04:00:00.000Z'), // 105,000 -> exactly 100,000
        order(10_000n, '2026-08-10T04:00:00.000Z', { shipCents: 500n, refunds: [{ cents: 3n, status: 'COMPLETED', changedAt: '2026-08-12T04:00:00.000Z' }] }), // 9,497 -> floor(94,970,000/10,500) = 9,044
        order(10n, '2026-08-11T04:00:00.000Z'), // 10 -> floor(100,000/10,500) = 9
      ];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [{ n: 10, quarter: Q3, slots: 1, expiresAt: null }]);
      await kit.mkUser(10);
      const want = oracleDividend(input(Q3, orders, [], entries, 500n));
      expect(want.salesBaseCents).toBe(109_053n); // per order; floor of the sum would be 109,054
      expect(want.poolCents).toBe(10_905n); // 10%, floor
      expect([...want.shareNtd.values()]).toEqual([109n]);
      expect(want.remainderCents).toBe(5n);
      await expectReport(Q3, want);
      await settleAndCompare(Q3, want);
      const [s] = await kit.ds.query(`SELECT tax_bps FROM dividend_settlements WHERE quarter = $1`, [Q3]);
      expect(s.tax_bps).toBe(500);
    });

    it('tax turned on AFTER the quarter locked does not touch the locked quarter (taxEnabled as of the lock instant)', async () => {
      await seedTaxOn(kit, 5, '2026-10-05T00:00:00.000Z'); // Q3 locked at 2026-09-30T16:01Z, so this is later
      const orders: SeedOrder[] = [
        order(TWD(1050), '2026-08-10T04:00:00.000Z'),
        order(10_000n, '2026-08-10T04:00:00.000Z', { shipCents: 500n, refunds: [{ cents: 3n, status: 'COMPLETED', changedAt: '2026-08-12T04:00:00.000Z' }] }),
        order(10n, '2026-08-11T04:00:00.000Z'),
      ];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [{ n: 10, quarter: Q3, slots: 1, expiresAt: null }]);
      await kit.mkUser(10);
      const want = oracleDividend(input(Q3, orders, [], entries, 0n));
      expect(want.salesBaseCents).toBe(114_507n); // hand: 105,000 + 9,497 + 10, no tax removed
      expect(want.poolCents).toBe(11_450n);
      expect([...want.shareNtd.values()]).toEqual([114n]);
      expect(want.remainderCents).toBe(50n);
      await expectReport(Q3, want);
      await settleAndCompare(Q3, want);
      const [s] = await kit.ds.query(`SELECT tax_bps FROM dividend_settlements WHERE quarter = $1`, [Q3]);
      expect(s.tax_bps).toBe(0);
    });

    it('an OPEN quarter (preview) uses the tax setting of today and counts every completed refund, whenever it happened', async () => {
      await seedTaxOn(kit, 5, '2026-11-01T00:00:00.000Z');
      (kit.settings as unknown as { invalidate: () => void }).invalidate();
      const Q4 = '2026Q4';
      const orders: SeedOrder[] = [
        order(TWD(1050), '2026-11-02T04:00:00.000Z'),
        order(10_000n, '2026-11-03T04:00:00.000Z', { shipCents: 500n, refunds: [{ cents: 3n, status: 'COMPLETED', changedAt: '2026-11-20T04:00:00.000Z' }] }),
      ];
      await seedOrders(kit, orders);
      const entries = await seedEntries(kit, [{ n: 10, quarter: Q4, slots: 1, expiresAt: null }]);
      await kit.mkUser(10);
      const want = oracleDividend(input(Q4, orders, [], entries, 500n, null));
      expect(want.salesBaseCents).toBe(109_044n); // hand: 100,000 + 9,044
      const r = await expectReport(Q4, want);
      expect(r.locked).toBe(false);
      // a quarter that is not locked is never settled
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q4)).toMatchObject({ outcome: 'NOT_LOCKED' });
      expect(await kit.count('dividend_settlements')).toBe(0);
    });
  });

  describe('C4 slots: end of quarter, carry-forward, expiry, sub-accounts', () => {
    it('hand numbers: edits inside the quarter (last wins), carry-forward, expiry at/after the quarter end, not resurrected, later quarter ignored, sub-accounts', async () => {
      const orders = [order(TWD(1_000_000), '2026-08-10T04:00:00.000Z')];
      await seedOrders(kit, orders);
      await mkAccount(kit, 20); // root A
      await mkAccount(kit, 21, { parentN: 20 }); // sub-account of A, no slot entry of its own
      await mkAccount(kit, 22, { parentN: 20 }); // sub-account of A WITH its own entry (D1/D4: counted as its own holder)
      for (const n of [23, 24, 25, 26, 27]) await mkAccount(kit, n);
      const entries = await seedEntries(kit, [
        { n: 20, quarter: '2026Q2', slots: 1, expiresAt: null },
        { n: 20, quarter: Q3, slots: 3, expiresAt: null },
        { n: 20, quarter: Q3, slots: 5, expiresAt: null }, // 1 -> 3 -> 5 in the same quarter: the END number is 5, never an average
        { n: 23, quarter: '2026Q2', slots: 2, expiresAt: null }, // nothing in Q3: carried forward
        { n: 24, quarter: '2026Q1', slots: 9, expiresAt: null },
        { n: 24, quarter: '2026Q2', slots: 4, expiresAt: '2026-08-01T00:00:00.000Z' }, // expired before the end of Q3 -> 0, Q1 NOT resurrected
        { n: 25, quarter: Q3, slots: 6, expiresAt: '2026-09-30T16:00:00.000Z' }, // expires exactly at the end of Q3 -> 0
        { n: 26, quarter: Q3, slots: 3, expiresAt: '2026-09-30T16:00:00.001Z' }, // 1 ms after the end -> still counts
        { n: 27, quarter: '2026Q4', slots: 50, expiresAt: null }, // a later quarter does not exist yet for Q3
        { n: 22, quarter: Q3, slots: 2, expiresAt: null },
      ]);
      const want = oracleDividend(input(Q3, orders, [], entries));
      expect(want.totalSlots).toBe(12n); // hand: 5 + 2 + 2 + 3
      expect(want.poolCents).toBe(10_000_000n); // 1,000,000 TWD x 10% = 100,000 TWD
      // hand: 100,000 x 5/12 = 41,666.66 ; x 2/12 = 16,666.66 (twice) ; x 3/12 = 25,000 => 41,666 + 16,666 + 16,666 + 25,000 = 99,998 NTD
      expect(want.remainderCents).toBe(200n);
      expect(new Set(want.shareNtd.keys())).toEqual(new Set([20, 22, 23, 26].map((n) => kit.U(n))));
      await expectReport(Q3, want);
      const { got } = await settleAndCompare(Q3, want);
      expect(got.items.has(kit.U(21))).toBe(false); // the sub-account without an entry takes no slot and gets no line
      expect(got.items.get(kit.U(22))?.cents).toBe(1_666_600n);
      expect((await kit.ds.query(`SELECT total_slots FROM dividend_settlements WHERE quarter = $1`, [Q3]))[0].total_slots).toBe(12);
      // the open quarter after it: 5 + 2 + 2 + 50 (the Q2 entry of 24 is long expired, 25 and 26 expired at the end of Q3)
      const q4 = oracleDividend(input('2026Q4', [], [], entries, 0n, null));
      expect(q4.totalSlots).toBe(59n);
      expect((await kit.report.report('2026Q4')).totals.totalSlots).toBe(59);
    });

    it('nobody holds a valid slot (all expired): the fund is 0 although the quarter has sales; the quarter completes with no item', async () => {
      const orders = [order(TWD(500_000), '2026-08-10T04:00:00.000Z')];
      await seedOrders(kit, orders);
      await kit.mkUser(10);
      const entries = await seedEntries(kit, [{ n: 10, quarter: Q3, slots: 4, expiresAt: '2026-08-05T00:00:00.000Z' }]);
      const want = oracleDividend(input(Q3, orders, [], entries));
      expect(want.rawPoolCents).toBe(5_000_000n);
      expect(want.poolCents).toBe(0n);
      expect(want.remainderCents).toBe(0n);
      await expectReport(Q3, want);
      const { res } = await settleAndCompare(Q3, want);
      expect(res).toMatchObject({ outcome: 'COMPLETED', credited: 0, pending: 0 });
      expect(await kit.count('dividend_settlement_items')).toBe(0);
      expect(await dividendTxCount()).toBe(0);
    });
  });

  describe('C6 lock: a settled quarter is frozen (E1 is still open: current behavior is recorded, not judged)', () => {
    it('after COMPLETED: moving orders / rates / tax / refunds changes the live report but never the snapshot, the wallets or a second run', async () => {
      const orders = [order(TWD(1_000_000), '2026-08-10T04:00:00.000Z')];
      const [orderId] = await seedOrders(kit, orders);
      await kit.mkUser(10);
      await kit.mkUser(11);
      const entries = await seedEntries(kit, [
        { n: 10, quarter: Q3, slots: 5, expiresAt: null },
        { n: 11, quarter: Q3, slots: 95, expiresAt: null },
      ]);
      const want = oracleDividend(input(Q3, orders, [], entries));
      const { got: before } = await settleAndCompare(Q3, want);
      expect(before.pool).toBe(10_000_000n); // hand: 1,000,000 TWD x 10%
      expect([before.items.get(kit.U(10))?.cents, before.items.get(kit.U(11))?.cents]).toEqual([500_000n, 9_500_000n]); // 5,000 and 95,000 NTD
      const w10 = await walletCents(kit.U(10));
      const w11 = await walletCents(kit.U(11));
      expect(w10).toBe(oraclePointsCents(5000n, FX, PEG));
      expect(w11).toBe(oraclePointsCents(95000n, FX, PEG));
      const txs = await dividendTxCount();
      expect(txs).toBe(2);

      // E1 (open question, current behavior): status and reward date are read LIVE, so the live report of a settled quarter moves ...
      await kit.ds.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = $1`, [orderId]);
      expect((await kit.report.report(Q3)).totals.poolCents).toBe(0);
      await kit.ds.query(`UPDATE orders SET status = 'DELIVERED' WHERE id = $1`, [orderId]);
      await seedOrders(kit, [order(TWD(5_000_000), '2026-08-11T04:00:00.000Z')]);
      await seedRates(kit, [{ bps: 3000n, effective: '2026-07-01' }]);
      await seedTaxOn(kit, 10, '2026-12-01T00:00:00.000Z');
      expect((await kit.report.report(Q3)).totals.poolCents).toBeGreaterThan(10_000_000);
      // ... a refund completed after the lock is shown apart and is NOT applied to the pool (frozen)
      await kit.ds.query(`DELETE FROM orders WHERE id <> $1`, [orderId]);
      await clearRates(kit);
      await kit.ds.getRepository(RmaRequest).insert({
        orderId,
        buyerId: kit.U(1),
        shopId: kit.U(2),
        status: 'COMPLETED',
        reason: 'r',
        statusChangedAt: new Date('2026-10-20T04:00:00.000Z'),
        bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' },
        refundAmount: '100000.00',
      } as never);
      const live = await kit.report.report(Q3);
      expect(live.totals.poolCents).toBe(10_000_000);
      expect(live.refundsAfterLock).toMatchObject({ refundCents: 10_000_000, appliedToPool: false });

      // ... but the settled numbers do not move: no recomputation, same hash, same amounts, nobody is paid twice
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'ALREADY_COMPLETED', credited: 0, snapshotCreated: false });
      expect(await job.run()).toEqual([]);
      expect(await kit.service.runAll()).toEqual([]);
      const after = await readSettlement(kit, Q3);
      expect(after).toEqual(before);
      expect(await walletCents(kit.U(10))).toBe(w10);
      expect(await walletCents(kit.U(11))).toBe(w11);
      expect(await dividendTxCount()).toBe(txs);
    });

    it('slot edits of a locked quarter are refused (nothing written); an edit of the open quarter needs a reason and never changes a settled quarter', async () => {
      await seedOrders(kit, [order(TWD(1_000_000), '2026-08-10T04:00:00.000Z')]);
      await kit.mkUser(10);
      await seedEntries(kit, [{ n: 10, quarter: Q3, slots: 5, expiresAt: null }]);
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
      const before = await readSettlement(kit, Q3);
      const entriesBefore = await kit.count('dividend_slot_entries');
      await expect(kit.slots.setSlots(ADMIN, { userId: kit.U(10), slots: 50, quarter: Q3, reason: 'late fix' })).rejects.toMatchObject({ code: ErrorCode.DIVIDEND_QUARTER_LOCKED });
      expect(await kit.count('dividend_slot_entries')).toBe(entriesBefore);
      // the open quarter (2026Q4) accepts the edit with its reason recorded; the settled Q3 stays as it was
      await kit.slots.setSlots(ADMIN, { userId: kit.U(10), slots: 50, quarter: '2026Q4', reason: 'correct the number' });
      const [e] = await kit.ds.query(`SELECT quarter, slots, reason, created_by FROM dividend_slot_entries ORDER BY seq DESC LIMIT 1`);
      expect(e).toMatchObject({ quarter: '2026Q4', slots: 50, reason: 'correct the number', created_by: ADMIN.id });
      expect(await readSettlement(kit, Q3)).toEqual(before);
      // an adjustment of a settled quarter after its lock does not exist in the code (spec silent): nothing to test beyond the refusal above
    });
  });

  describe('C5 automatic credit', () => {
    async function world5() {
      await seedOrders(kit, [order(TWD(1_000_000), '2026-08-10T04:00:00.000Z')]);
      await mkAccount(kit, 10);
      await kit.ds.query(`UPDATE wallets SET available_balance = 10.50 WHERE user_id = $1`, [kit.U(10)]); // a balance that already exists
      await mkAccount(kit, 11, { wallet: false }); // no wallet: skipped, never created
      await mkAccount(kit, 12, { status: 'DELETED' });
      await mkAccount(kit, 13);
      await mkAccount(kit, 14);
      return seedEntries(kit, [
        { n: 10, quarter: Q3, slots: 5, expiresAt: null },
        { n: 11, quarter: Q3, slots: 30, expiresAt: null },
        { n: 12, quarter: Q3, slots: 20, expiresAt: null },
        { n: 13, quarter: Q3, slots: 1, expiresAt: null },
        { n: 14, quarter: Q3, slots: 44, expiresAt: null },
      ]);
    }
    const c5Tables = async () => ({
      settlements: await kit.count('dividend_settlements'),
      items: await kit.count('dividend_settlement_items'),
      walletTx: await kit.count('wallet_transactions'),
      audit: await kit.count('audit_logs'),
    });

    it('default is OFF (registry default false, no row): the hourly job, runAll and a manual run write NOTHING; a stored value that is not the boolean true counts as off', async () => {
      await world5();
      expect(await kit.settings.get('dividendAutoCreditEnabled')).toBe(false);
      const walletsBefore = await kit.ds.query(`SELECT user_id, available_balance::text AS b FROM wallets ORDER BY user_id`);
      const states: Array<boolean | string | number | null> = [null, false, 'true', 1];
      for (const v of states) {
        await kit.setSwitch(null);
        if (v !== null) await kit.ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendAutoCreditEnabled', $1::jsonb)`, [JSON.stringify(v)]);
        expect(await job.run()).toEqual([]);
        expect(await kit.service.runAll()).toEqual([]);
        expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'DISABLED', snapshotCreated: false });
        expect(await c5Tables()).toEqual({ settlements: 0, items: 0, walletTx: 0, audit: 0 });
      }
      expect(await kit.ds.query(`SELECT user_id, available_balance::text AS b FROM wallets ORDER BY user_id`)).toEqual(walletsBefore);
      expect(kit.ctx.fx.calls).toBe(0);
    });

    it('ON: pays each account once; reruns (job, runAll, manual) pay nothing, move nothing and keep the snapshot byte-identical; balances = oracle points; sum(items)+remainder = pool', async () => {
      const entries = await world5();
      const orders = [order(TWD(1_000_000), '2026-08-10T04:00:00.000Z')];
      const want = oracleDividend(input(Q3, orders, [], entries));
      // hand: pool 10,000,000 cents = 100,000 NTD ; slots 5/11?30/20/1/44 of 100 -> 5,000 / 30,000 / 20,000 / 1,000 / 44,000 NTD, remainder 0
      expect(want.poolCents).toBe(10_000_000n);
      expect(want.remainderCents).toBe(0n);
      await kit.setSwitch(true);
      const first = await job.run();
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({ quarter: Q3, outcome: 'COMPLETED', credited: 3, skipped: 2, errors: 0, pending: 0, snapshotCreated: true });
      const snap = await readSettlement(kit, Q3);
      expect(diffSnapshot(want, snap!)).toBe('');
      expect(snap!.status).toBe('COMPLETED');
      // reconciliation: every line (credited and both skip kinds) + the remainder = the pool; paid_total = credited lines only
      expect(snap!.items.get(kit.U(11))?.status).toBe('SKIPPED_NO_WALLET');
      expect(snap!.items.get(kit.U(12))?.status).toBe('SKIPPED_NO_WALLET');
      const credited = [...snap!.items.values()].filter((i) => i.status === 'CREDITED');
      expect(snap!.paid).toBe(credited.reduce((a, i) => a + i.cents, 0n));
      expect(snap!.paid).toBe(500_000n + 100_000n + 4_400_000n); // 5,000 + 1,000 + 44,000 NTD
      // wallets: pre-existing 10.50 + points of 5,000 NTD; points of 1,000 and 44,000; skipped accounts untouched; none negative
      expect(await walletCents(kit.U(10))).toBe(1050n + oraclePointsCents(5000n, FX, PEG));
      expect(await walletCents(kit.U(13))).toBe(oraclePointsCents(1000n, FX, PEG));
      expect(await walletCents(kit.U(14))).toBe(oraclePointsCents(44000n, FX, PEG));
      expect(await walletCents(kit.U(12))).toBe(0n);
      expect((await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallets WHERE user_id = $1`, [kit.U(11)]))[0].n).toBe(0); // no wallet was created for the skipped one
      expect((await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallets WHERE available_balance < 0`))[0].n).toBe(0);
      expect(await dividendTxCount()).toBe(3);
      const balances = await kit.ds.query(`SELECT user_id, available_balance::text AS b FROM wallets ORDER BY user_id`);
      const tables = await c5Tables();

      // second and third run: nothing moves
      expect(await job.run()).toEqual([]);
      expect(await kit.service.runAll()).toEqual([]);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'ALREADY_COMPLETED', credited: 0, skipped: 0, snapshotCreated: false });
      expect(await readSettlement(kit, Q3)).toEqual(snap);
      expect(await kit.ds.query(`SELECT user_id, available_balance::text AS b FROM wallets ORDER BY user_id`)).toEqual(balances);
      expect(await dividendTxCount()).toBe(3);
      expect((await c5Tables()).walletTx).toBe(tables.walletTx);
      // the data of the quarter changes afterwards: still the snapshot
      await seedOrders(kit, [order(TWD(2_000_000), '2026-08-12T04:00:00.000Z')]);
      await kit.service.runAll();
      expect(await readSettlement(kit, Q3)).toEqual(snap);
      expect(await dividendTxCount()).toBe(3);
    });

    it('interrupted run (switch turned off mid-way) then resumed: nobody is paid twice, replaying an item is refused, the final books equal the oracle', async () => {
      const entries = await world5();
      const orders = [order(TWD(1_000_000), '2026-08-10T04:00:00.000Z')];
      const want = oracleDividend(input(Q3, orders, [], entries));
      await kit.setSwitch(true);
      const seen: string[] = [];
      const replays: unknown[] = [];
      const service = kit.service as unknown as { payItem: (id: string) => Promise<string> };
      kit.service.beforeItem = async (id) => {
        seen.push(id);
        if (seen.length === 3) for (const done of seen.slice(0, 2)) replays.push(await service.payItem(done)); // the same item again, while RUNNING
        if (seen.length === 4) await kit.setSwitch(false);
      };
      const first = await kit.service.runQuarter(Q3);
      expect(first).toMatchObject({ outcome: 'PARTIAL', snapshotCreated: true });
      expect(first.pending).toBeGreaterThan(0);
      expect(replays).toEqual(['GONE', 'GONE']); // already claimed: nothing happens
      expect((await readSettlement(kit, Q3))!.status).toBe('RUNNING');
      kit.service.beforeItem = null;
      await kit.setSwitch(true);
      const second = await kit.service.runQuarter(Q3);
      expect(second).toMatchObject({ outcome: 'COMPLETED', snapshotCreated: false, pending: 0, errors: 0 });
      expect(first.credited + second.credited).toBe(3);
      expect(first.skipped + second.skipped).toBe(2);
      const snap = (await readSettlement(kit, Q3))!;
      expect(diffSnapshot(want, snap)).toBe('');
      expect(snap.paid).toBe(500_000n + 100_000n + 4_400_000n);
      expect(await walletCents(kit.U(10))).toBe(1050n + oraclePointsCents(5000n, FX, PEG));
      expect(await walletCents(kit.U(13))).toBe(oraclePointsCents(1000n, FX, PEG));
      expect(await walletCents(kit.U(14))).toBe(oraclePointsCents(44000n, FX, PEG));
      expect(await dividendTxCount()).toBe(3);
      expect((await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallet_transactions WHERE reason = 'DIVIDEND' AND ref_id IS NOT NULL`))[0].n).toBe(3);
    });

    it('dividendAutoCreditFromQuarter: not set = nothing settled, a later quarter = BEFORE_START, the quarter itself = settled', async () => {
      await world5();
      await kit.setSwitch(true);
      await kit.setFrom(null);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FROM_REQUIRED' });
      expect(await kit.service.runAll()).toEqual([]);
      await kit.setFrom(20264); // 2026 Q4
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'BEFORE_START' });
      expect(await kit.service.runAll()).toEqual([]);
      expect(await c5Tables()).toEqual({ settlements: 0, items: 0, walletTx: 0, audit: expect.any(Number) });
      await kit.setFrom(20263);
      expect(await kit.service.runAll()).toEqual([expect.objectContaining({ quarter: Q3, outcome: 'COMPLETED' })]);
    });

    it('a quarter still inside its edit window is not settled (NOT_LOCKED) and writes nothing; when it locks, it is', async () => {
      await world5();
      await kit.setXX(60); // Q3 locks 60 days after its end: 2026-11-29, after the kit clock (11-15)
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'NOT_LOCKED' });
      expect(await kit.service.runAll()).toEqual([]);
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
      await kit.setXX(0);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
    });
  });
});
