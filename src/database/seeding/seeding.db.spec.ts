import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AppendOnlyTruncateGuard1724760000000 } from '../migrations/1724760000000-AppendOnlyTruncateGuard';
import { DividendRates1724740000000 } from '../migrations/1724740000000-DividendRates';
import { DividendSettlements1724830000000 } from '../migrations/1724830000000-DividendSettlements';
import { DividendSlots1724750000000 } from '../migrations/1724750000000-DividendSlots';
import { SystemSettings1724700000000 } from '../migrations/1724700000000-SystemSettings';
import { buildSettlementStack, DIVIDEND_SETTLEMENT_ENTITIES, KIT_FX, KIT_NOW, KIT_PEG, KitCtx } from '../../common/testing/dividend-settlement-kit';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { seedDividendQ3Demo } from './dividend-q3-demo';
import { seedTestAccounts, TEST_ACCOUNTS_ENTITIES } from './test-accounts';

const URL = process.env.TEST_DB_URL;
const PASSWORD = 'Test@1234';

/**
 * The seeds a deploy runs on a database that is already in use must be CREATE-ONLY, and the Q3 dividend demo must settle to the
 * hand-calculated numbers (28,880.00 base, 10% -> 2,888.00, shares 1,444 / 866 / 577, remainder 1.00).
 */
(URL ? describe : describe.skip)('seeds on a database in use (real Postgres)', () => {
  jest.setTimeout(180000);
  let ds: DataSource;
  const entities = [...new Set([...TEST_ACCOUNTS_ENTITIES, ...DIVIDEND_SETTLEMENT_ENTITIES])];

  beforeAll(async () => {
    ds = await openScratchDb('t_seeding', { entities, synchronize: true });
    const qr = ds.createQueryRunner();
    for (const m of [
      new SystemSettings1724700000000(),
      new DividendRates1724740000000(),
      new DividendSlots1724750000000(),
      new AppendOnlyTruncateGuard1724760000000(),
      new DividendSettlements1724830000000(),
    ]) {
      await m.up(qr);
    }
    await qr.release();
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_seeding');
  });

  const count = async (table: string) => Number((await ds.query(`SELECT count(*)::int AS n FROM ${table}`))[0].n);
  const snapshot = async () => ({
    users: await ds.query(`SELECT email, password_hash, wallet_pin_hash, status, roles, mlm_rank, referrer_id, shop_id FROM users ORDER BY email`),
    wallets: await ds.query(`SELECT user_id, available_balance, frozen_balance FROM wallets ORDER BY user_id`),
    shops: await ds.query(`SELECT id, name, bank_info, status FROM shops ORDER BY id`),
    variants: await ds.query(`SELECT sku, selling_price FROM inventory_variants ORDER BY sku`),
    stock: await ds.query(`SELECT variant_id, available_stock, reserved_stock FROM warehouse_inventories ORDER BY variant_id`),
    counts: [await count('users'), await count('wallets'), await count('shops'), await count('products'), await count('inventory_variants'), await count('warehouse_inventories'), await count('mlm_closure')],
  });

  it('test accounts: a second run changes nothing that people may have changed (password, status, rank, balance, bank info, price, stock)', async () => {
    await seedTestAccounts(ds, { password: PASSWORD });
    const first = await snapshot();
    expect(first.counts.every((n) => n > 0)).toBe(true);

    // what a customer's testers do on a live database
    await ds.query(`UPDATE users SET password_hash = 'CHANGED', wallet_pin_hash = 'CHANGED-PIN', mlm_rank = 7 WHERE email = 'a@mq.com'`);
    await ds.query(`UPDATE users SET status = 'LOCKED' WHERE email = 'mua@mq.com'`);
    await ds.query(`UPDATE users SET referrer_id = NULL WHERE email = 'b@mq.com'`);
    await ds.query(`UPDATE wallets SET available_balance = 1300.50, frozen_balance = 25.00 WHERE user_id = (SELECT id FROM users WHERE email = 'a@mq.com')`);
    await ds.query(`UPDATE shops SET name = 'Renamed by the seller', bank_info = '{"bankName":"Changed"}'::jsonb`);
    await ds.query(`UPDATE inventory_variants SET selling_price = 1.00 WHERE sku = 'T-LAPTOP-14'`);
    await ds.query(`UPDATE warehouse_inventories SET available_stock = 7, reserved_stock = 3`);
    const mutated = await snapshot();
    expect(mutated).not.toEqual(first);

    await seedTestAccounts(ds, { password: PASSWORD }); // what `deploy.sh --seed` does
    expect(await snapshot()).toEqual(mutated); // nothing was overwritten, nothing duplicated
  });

  it('test accounts: resetExisting (SEED_UPDATE_EXISTING=1) restores the seed values, for throw-away databases', async () => {
    await seedTestAccounts(ds, { password: PASSWORD });
    await ds.query(`UPDATE users SET mlm_rank = 7, status = 'LOCKED' WHERE email = 'a@mq.com'`);
    await ds.query(`UPDATE wallets SET available_balance = 1300.50 WHERE user_id = (SELECT id FROM users WHERE email = 'a@mq.com')`);
    await seedTestAccounts(ds, { password: PASSWORD, resetExisting: true });
    const [a] = await ds.query(`SELECT mlm_rank, status FROM users WHERE email = 'a@mq.com'`);
    expect(a).toEqual({ mlm_rank: 5, status: 'ACTIVE' });
    const [w] = await ds.query(`SELECT available_balance FROM wallets WHERE user_id = (SELECT id FROM users WHERE email = 'a@mq.com')`);
    expect(Number(w.available_balance)).toBe(1000);
  });

  it('Q3 dividend demo: created once, never duplicated, and settles to the hand-calculated shares', async () => {
    await seedTestAccounts(ds, { password: PASSWORD }); // idempotent: the tests do not depend on their order
    // a@mq.com already holds a 2026 Q4 row (the customer entered 1000 slots expiring 27/11): the Q3 demo row must still be added
    const [{ id: saId }] = await ds.query(`SELECT id FROM users WHERE email = 'sa@mq.com'`);
    const [{ id: aId }] = await ds.query(`SELECT id FROM users WHERE email = 'a@mq.com'`);
    await ds.query(
      `INSERT INTO dividend_slot_entries (user_id, quarter, slots, expires_at, kind, reason, created_by) VALUES ($1, '2026Q4', 1000, '2026-11-27T02:33:00Z', 'SET', 'customer', $2)`,
      [aId, saId],
    );

    const r1 = await seedDividendQ3Demo(ds);
    expect(r1).toEqual({ skipped: null, slotRows: 3, orders: 4 });
    const r2 = await seedDividendQ3Demo(ds);
    expect(r2).toEqual({ skipped: null, slotRows: 0, orders: 0 });
    expect(await count('dividend_slot_entries')).toBe(4); // 3 demo + the customer's Q4 row
    expect(Number((await ds.query(`SELECT count(*)::int AS n FROM orders WHERE code LIKE 'DEMO-Q3-%'`))[0].n)).toBe(4);
    expect(Number((await ds.query(`SELECT count(*)::int AS n FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE code LIKE 'DEMO-Q3-%')`))[0].n)).toBe(4);

    const ctx: KitCtx = {
      fx: { rate: KIT_FX, calls: 0, asOf: null },
      peg: { value: KIT_PEG },
      notify: { toUser: jest.fn(async () => undefined), toPayoutStaff: jest.fn(async () => undefined) },
    };
    const stack = buildSettlementStack(ds, ctx);
    stack.service.now = () => KIT_NOW; // 2026-11-15: 2026Q3 has ended and is locked, 2026Q4 is current
    stack.report.now = () => KIT_NOW;
    stack.slots.now = () => KIT_NOW;

    // the report of the ended, locked quarter: the hand calculation
    //   base 18900 + 4980 + 1800 + 3200 = 28880.00 (shipping 5.00 per order excluded); 10% = 2888.00; 10 slots in total
    //   a 5/10 -> 1444 | b 3/10 -> 866.4 -> 866 | c 2/10 -> 577.6 -> 577 | remainder 2888 - 2887 = 1.00
    const rep = await stack.report.report('2026Q3');
    expect(rep.locked).toBe(true);
    expect(rep.totals.salesBaseCents).toBe(2_888_000);
    expect(rep.totals.orderCount).toBe(4);
    expect(rep.totals.poolCents).toBe(288_800);
    expect(rep.totals.totalSlots).toBe(10);
    const shares = Object.fromEntries(rep.byAccount.map((x) => [x.email, x.shareNtd]));
    expect(shares).toEqual({ 'a@mq.com': 1444, 'b@mq.com': 866, 'c@mq.com': 577 });
    expect(rep.remainder.cents).toBe(100);

    // the demo slots expire right after Q3: nothing carries into Q4 (a's own Q4 row, 1000 slots expiring before its end, counts 0)
    const q4 = await stack.report.report('2026Q4');
    expect(q4.totals.totalSlots).toBe(0);

    // arm the payout the way an admin does, then settle Q3: every wallet gets its share (TWD -> points at the stub rate)
    await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendAutoCreditEnabled', 'true'::jsonb), ('dividendAutoCreditFromQuarter', '20263'::jsonb)`);
    const before = new Map<string, number>(
      (await ds.query(`SELECT u.email, w.available_balance FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.email IN ('a@mq.com','b@mq.com','c@mq.com')`)).map(
        (x: { email: string; available_balance: string }) => [x.email, Number(x.available_balance)],
      ),
    );
    const run = await stack.service.runQuarter('2026Q3');
    expect(run.outcome).toBe('COMPLETED');
    const items = await ds.query(`SELECT u.email, i.amount_twd_cents::text AS cents, i.status FROM dividend_settlement_items i JOIN users u ON u.id = i.user_id WHERE i.quarter = '2026Q3' ORDER BY u.email`);
    expect(items).toEqual([
      { email: 'a@mq.com', cents: '144400', status: 'CREDITED' },
      { email: 'b@mq.com', cents: '86600', status: 'CREDITED' },
      { email: 'c@mq.com', cents: '57700', status: 'CREDITED' },
    ]);
    // points = TWD x 0.0312 / 0.99999, to 2 decimals: 1444 -> 45.05 | 866 -> 27.02 | 577 -> 18.00
    const after = new Map<string, number>(
      (await ds.query(`SELECT u.email, w.available_balance FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.email IN ('a@mq.com','b@mq.com','c@mq.com')`)).map(
        (x: { email: string; available_balance: string }) => [x.email, Number(x.available_balance)],
      ),
    );
    const gain = (e: string) => Math.round(((after.get(e) ?? 0) - (before.get(e) ?? 0)) * 100) / 100;
    expect([gain('a@mq.com'), gain('b@mq.com'), gain('c@mq.com')]).toEqual([45.05, 27.02, 18.0]);
    // running it again pays nobody twice
    expect((await stack.service.runQuarter('2026Q3')).outcome).toBe('ALREADY_COMPLETED');
  });

  it('Q3 dividend demo without the test accounts does nothing and says so', async () => {
    const empty = await openScratchDb('t_seeding_empty', { entities, synchronize: true });
    try {
      const qr = empty.createQueryRunner();
      await new DividendSlots1724750000000().up(qr);
      await qr.release();
      const r = await seedDividendQ3Demo(empty);
      expect(r.skipped).toMatch(/test accounts/);
      expect(r.slotRows + r.orders).toBe(0);
    } finally {
      await dropScratchDb(empty, 't_seeding_empty');
    }
  });
});
