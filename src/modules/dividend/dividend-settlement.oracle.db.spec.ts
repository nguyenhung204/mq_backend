import 'reflect-metadata';
import { DividendSettlementKit, openDividendSettlementDb, Q3 } from '../../common/testing/dividend-settlement-kit';

const URL = process.env.TEST_DB_URL;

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

/**
 * INV-D3 end to end: random orders, slots and (half of the seeds) a mid-quarter rate change go through the real report and the real
 * settlement; the amounts in the database are compared with an oracle computed here from the same random data, in BigInt.
 */
(URL ? describe : describe.skip)('dividend settlement against an independent BigInt oracle (real Postgres)', () => {
  jest.setTimeout(180000);
  let kit: DividendSettlementKit;
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_c5_oracle');
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
    await kit.ds.query(`ALTER TABLE dividend_rates DISABLE TRIGGER USER`);
    await kit.ds.query(`DELETE FROM dividend_rates`);
    await kit.ds.query(`ALTER TABLE dividend_rates ENABLE TRIGGER USER`);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i: sum(items) + remainder = pool and each item equals the oracle', async (seed) => {
    const r = rng(seed * 7919);
    const withRateChange = seed % 2 === 0;
    const CHANGE_DAY = '2026-08-15';
    if (withRateChange) {
      await kit.ds.query(`ALTER TABLE dividend_rates DISABLE TRIGGER USER`);
      await kit.ds.query(`INSERT INTO dividend_rates (rate_bps, effective_date, reason, created_by) VALUES (1200, $1, 'test', $2)`, [CHANGE_DAY, kit.U(900)]);
      await kit.ds.query(`ALTER TABLE dividend_rates ENABLE TRIGGER USER`);
    }
    let before = 0n;
    let from = 0n;
    for (let i = 0; i < int(r, 3, 12); i += 1) {
      const total = int(r, 100, 500_000);
      const ship = int(r, 0, Math.min(total, 500));
      const day = int(r, 1, 80); // 2026-07-01 .. 2026-09-18 (Taipei noon)
      const d = new Date(Date.UTC(2026, 6, day, 4, 0, 0));
      const taipeiDay = new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
      await kit.mkOrder(`${total}.00`, { shipping: `${ship}.00`, eligibleAt: d.toISOString() });
      const base = BigInt(total - ship) * 100n;
      if (withRateChange && taipeiDay >= CHANGE_DAY) from += base;
      else before += base;
    }
    const pool = withRateChange ? (before * 1000n) / 10000n + (from * 1200n) / 10000n : ((before + from) * 1000n) / 10000n;
    const holders = Array.from({ length: int(r, 1, 15) }, (_, i) => ({ n: 10 + i, slots: int(r, 1, 100) }));
    for (const h of holders) await kit.addSlots(await kit.mkUser(h.n), h.slots);
    await kit.setSwitch(true);

    expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', errors: 0, pending: 0 });

    const totalSlots = BigInt(holders.reduce((a, h) => a + h.slots, 0));
    const [s] = await kit.ds.query(`SELECT pool_cents::text AS pool, remainder_cents::text AS rem, paid_total_twd_cents::text AS paid FROM dividend_settlements WHERE quarter = $1`, [Q3]);
    const rows: Array<{ user_id: string; cents: string; status: string }> = await kit.ds.query(
      `SELECT user_id, amount_twd_cents::text AS cents, status FROM dividend_settlement_items WHERE quarter = $1`,
      [Q3],
    );
    expect(BigInt(s.pool)).toBe(pool);
    let paid = 0n;
    for (const h of holders) {
      const want = ((pool * BigInt(h.slots)) / (totalSlots * 100n)) * 100n;
      const got = rows.find((x) => x.user_id === kit.U(h.n))!;
      expect(BigInt(got.cents)).toBe(want);
      paid += want;
    }
    expect(rows).toHaveLength(holders.length);
    expect(paid + BigInt(s.rem)).toBe(pool);
    expect(rows.reduce((a, x) => a + BigInt(x.cents), 0n) + BigInt(s.rem)).toBe(BigInt(s.pool));
    // every account here has a wallet: what was credited is what the books say was paid
    expect(BigInt(s.paid)).toBe(rows.filter((x) => x.status === 'CREDITED').reduce((a, x) => a + BigInt(x.cents), 0n));
  });
});
