import 'reflect-metadata';
import { clearRates, diffSnapshot, mkAccount, readSettlement, seedEntries, seedOrders, seedRates, seedTaxOn, SeedOrder } from '../../common/testing/dividend-oracle-db';
import { oQuarterRange, oracleDividend, oraclePointsCents, OEntry, ORate, textToCents } from '../../common/testing/dividend-oracle';
import { DividendSettlementKit, KIT_FX, KIT_PEG, openDividendSettlementDb } from '../../common/testing/dividend-settlement-kit';

/**
 * Area C, large deterministic set: 50 root accounts (+ sub-accounts, some with an entry of their own), 3 settled quarters (2026Q1..Q3,
 * locked at the kit clock) and the open 2026Q4, ~380 orders with shipping, discount, partial refunds before and after the lock,
 * cancelled / returned / unfinished orders, instants right on the quarter edges, 4 rate rows (a tied date), slot versions written out of
 * quarter order with expiries, 3 tax histories. The oracle (common/testing/dividend-oracle.ts, BigInt, written from the spec) recomputes
 * every quarter from the raw seeds; the real runAll must match it to the cent, wallet by wallet. Fixed seeds, no clock, no sleep.
 */
const URL = process.env.TEST_DB_URL;
const FX = String(KIT_FX);
const PEG = String(KIT_PEG);
const QUARTERS = ['2026Q1', '2026Q2', '2026Q3'];
const ALL_Q = [...QUARTERS, '2026Q4'];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

const RATES: ORate[] = [
  { bps: 1200n, effective: '2026-02-17' },
  { bps: 800n, effective: '2026-05-09' },
  { bps: 1000n, effective: '2026-08-20' }, // superseded: same date as the next row, lower seq
  { bps: 1500n, effective: '2026-08-20' },
];

type TaxMode = 'off' | 'on' | 'mid';
/** tax in bps AS IT WAS at the lock instant of each quarter */
const taxFor = (mode: TaxMode, q: string): bigint => (mode === 'off' ? 0n : mode === 'on' ? 500n : q === '2026Q1' ? 0n : 700n);

function makeOrders(r: () => number): SeedOrder[] {
  const out: SeedOrder[] = [];
  for (const q of ALL_Q) {
    const { start, end } = oQuarterRange(q);
    const n = q === '2026Q4' ? 30 : 110;
    const times: number[] = [start - 1, start, end - 1, end]; // right on the edges
    for (let i = 0; i < n; i += 1) times.push(start - 2 * DAY + Math.floor(r() * (end - start + 4 * DAY)));
    for (const t of times) {
      const totalCents = BigInt(int(r, 100, 3_000_000));
      const shipCents = r() < 0.4 ? 0n : BigInt(int(r, 0, Number(totalCents < 50_000n ? totalCents : 50_000n)));
      const pick = r();
      const status = pick < 0.8 ? 'DELIVERED' : pick < 0.86 ? 'CANCELLED' : pick < 0.91 ? 'REFUNDED' : pick < 0.95 ? 'REFUND_APPROVED' : pick < 0.98 ? 'SHIPPED' : 'PAID';
      const refunds: SeedOrder['refunds'] = [];
      if (status === 'DELIVERED' && r() < 0.3) {
        for (let k = int(r, 1, 2); k > 0; k -= 1) {
          const done = r() < 0.85;
          const after = r() < 0.3;
          // after the lock of the quarter the order belongs to (end + 1 minute) or before it
          refunds.push({
            cents: BigInt(int(r, 1, Number(totalCents))),
            status: done ? 'COMPLETED' : r() < 0.5 ? 'REFUND_PENDING' : 'CLOSED',
            changedAt: iso(after ? end + int(r, 2, 40) * DAY : Math.min(t + int(r, 1, 20) * DAY, end - 1)),
          });
        }
      }
      out.push({ totalCents, shipCents, discountCents: BigInt(int(r, 0, 20_000)), status, eligibleAt: r() < 0.03 ? null : iso(t), orderedAt: iso(t - int(r, 0, 30) * DAY), refunds });
    }
  }
  return out;
}

(URL ? describe : describe.skip)('dividend: large deterministic set against the independent oracle (real Postgres)', () => {
  jest.setTimeout(300000);
  let kit: DividendSettlementKit;
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_sys_div_b');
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
    await kit.setSwitch(null);
  });

  async function build(seed: number, tax: TaxMode) {
    const r = rng(seed * 104_729);
    await seedRates(kit, RATES);
    if (tax === 'on') await seedTaxOn(kit, 5, '2025-12-01T00:00:00.000Z');
    if (tax === 'mid') await seedTaxOn(kit, 7, '2026-04-15T00:00:00.000Z'); // after the Q1 lock, before the Q2 lock
    (kit.settings as unknown as { invalidate: () => void }).invalidate();
    const orders = makeOrders(r);
    await seedOrders(kit, orders);

    // 50 root accounts (100..149): every 17th deleted, every 11th without a wallet; 15 sub-accounts (200..214), three with their own entry
    const roots = Array.from({ length: 50 }, (_, i) => 100 + i);
    for (const n of roots) await mkAccount(kit, n, { status: n % 17 === 0 ? 'DELETED' : 'ACTIVE', wallet: n % 11 !== 0 });
    const subs = Array.from({ length: 15 }, (_, i) => 200 + i);
    for (const [i, n] of subs.entries()) await mkAccount(kit, n, { parentN: roots[i * 3] });
    const raw: Array<Omit<OEntry, 'user'> & { n: number }> = [];
    for (const n of [...roots, 200, 205, 210]) {
      for (let k = int(r, 1, 4); k > 0; k -= 1) {
        const slots = int(r, 0, 100);
        const withExpiry = slots > 0 && r() < 0.15;
        raw.push({ n, quarter: ['2025Q4', ...ALL_Q][int(r, 0, 4)], slots, expiresAt: withExpiry ? iso(Date.UTC(2026, 1, 1) + int(r, 0, 330) * DAY) : null });
      }
    }
    for (let i = raw.length - 1; i > 0; i -= 1) {
      const j = int(r, 0, i);
      [raw[i], raw[j]] = [raw[j], raw[i]]; // written out of quarter order: only (quarter, seq) may decide
    }
    const entries = await seedEntries(kit, raw);
    return { orders, entries, roots, subs };
  }

  const walletsText = () => kit.ds.query(`SELECT user_id, available_balance::text AS b FROM wallets ORDER BY user_id`) as Promise<Array<{ user_id: string; b: string }>>;
  const userInfo = async () => {
    const users: Array<{ id: string; status: string; has: boolean }> = await kit.ds.query(
      `SELECT u.id, u.status, EXISTS (SELECT 1 FROM wallets w WHERE w.user_id = u.id) AS has FROM users u`,
    );
    return new Map(users.map((u) => [u.id, u]));
  };

  async function verify(seed: number, tax: TaxMode, quarters: string[], fromCode: number) {
    const { orders, entries } = await build(seed, tax);
    await kit.setFrom(fromCode);
    await kit.setSwitch(true);
    const results = await kit.service.runAll();
    // oldest first; the open quarter (2026Q4) is never settled and the quarters before the guard are never touched
    expect(results.map((x) => [x.quarter, x.outcome])).toEqual(quarters.map((q) => [q, 'COMPLETED']));
    for (const x of results) expect(x).toMatchObject({ errors: 0, pending: 0, snapshotCreated: true });
    expect(await kit.count('dividend_settlements')).toBe(quarters.length);

    const users = await userInfo();
    const expectedWallet = new Map<string, bigint>();
    let credited = 0;
    let zero = 0;
    let skippedNoWallet = 0;
    let totalPool = 0n;
    for (const q of quarters) {
      const want = oracleDividend({ quarter: q, orders, rates: RATES, entries, taxBps: taxFor(tax, q), lockWindowDays: 0 });
      const got = (await readSettlement(kit, q))!;
      expect(diffSnapshot(want, got)).toBe(''); // pool, remainder, every item to the cent, sum(items) + remainder = pool
      expect(got.status).toBe('COMPLETED');
      totalPool += want.poolCents;
      let paid = 0n;
      for (const [u, ntd] of want.shareNtd) {
        const it = got.items.get(u)!;
        const pts = oraclePointsCents(ntd, FX, PEG);
        const usr = users.get(u)!;
        const expected =
          usr.status === 'DELETED' || !usr.has ? 'SKIPPED_NO_WALLET' : ntd === 0n || pts === 0n ? 'SKIPPED_ZERO' : 'CREDITED';
        expect([u, it.status]).toEqual([u, expected]);
        expect(it.points).toBe(`${pts / 100n}.${String(pts % 100n).padStart(2, '0')}`);
        if (expected === 'CREDITED') {
          credited += 1;
          paid += ntd * 100n;
          expectedWallet.set(u, (expectedWallet.get(u) ?? 0n) + pts);
        } else if (expected === 'SKIPPED_ZERO') zero += 1;
        else skippedNoWallet += 1;
      }
      expect(got.paid).toBe(paid); // paid_total = credited lines only; the skipped lines stay in the remainder-side books
      // the live report of the (frozen, nothing moved since) quarter says the same
      const rep = await kit.report.report(q);
      expect([BigInt(rep.totals.poolCents), BigInt(rep.remainder.cents), rep.totals.totalSlots]).toEqual([want.poolCents, want.remainderCents, Number(want.totalSlots)]);
    }
    // the guard: quarters before it have no snapshot at all
    for (const q of QUARTERS.filter((x) => !quarters.includes(x))) expect(await readSettlement(kit, q)).toBeNull();

    // wallets: exactly the sum of the credited points of the oracle, never negative, one DIVIDEND transaction per credited line
    const wallets = await walletsText();
    for (const w of wallets) {
      expect(textToCents(w.b)).toBe(expectedWallet.get(w.user_id) ?? 0n);
      expect(textToCents(w.b) >= 0n).toBe(true);
    }
    expect((await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallet_transactions WHERE reason = 'DIVIDEND'`))[0].n).toBe(credited);
    const [{ s }] = await kit.ds.query(`SELECT COALESCE(SUM(amount), 0)::text AS s FROM wallet_transactions WHERE reason = 'DIVIDEND'`);
    expect(textToCents(s)).toBe([...expectedWallet.values()].reduce((a, b) => a + b, 0n));

    // the big picture is real: lots of money moved, every kind of line occurred somewhere across the seeds
    expect(credited).toBeGreaterThan(50);
    expect(totalPool).toBeGreaterThan(0n);

    // second run: nothing moves
    const snaps = new Map<string, unknown>();
    for (const q of quarters) snaps.set(q, await readSettlement(kit, q));
    expect(await kit.service.runAll()).toEqual([]);
    for (const q of quarters) expect(await readSettlement(kit, q)).toEqual(snaps.get(q));
    expect(await walletsText()).toEqual(wallets);
    return { credited, zero, skippedNoWallet, totalPool };
  }

  it.each([
    [1, 'off'],
    [2, 'on'],
    [3, 'mid'],
  ] as Array<[number, TaxMode]>)('seed %i, tax %s: three locked quarters match the oracle to the cent, wallets included', async (seed, tax) => {
    const s = await verify(seed, tax, QUARTERS, 20261);
    expect(s.skippedNoWallet).toBeGreaterThan(0);
  });

  it('first quarter 2026Q2: Q1 is never settled (no snapshot, no credit), Q2 and Q3 match the oracle, oldest first', async () => {
    await verify(4, 'off', ['2026Q2', '2026Q3'], 20262);
  });
});
