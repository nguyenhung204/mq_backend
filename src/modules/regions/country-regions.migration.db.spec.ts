import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  dropScratchDb,
  openScratchDb,
} from '../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../database/migrations/1724810000000-CountryRegions';
import { QuarterlyRankSnapshot } from '../commission/entities/quarterly-rank-snapshot.entity';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';

/** C3a on real Postgres: the migration (seed, backfill, FK, default rules, immutability trigger), up twice and down. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('country regions migration (C3a, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  const m = new CountryRegions1724810000000();

  const legacyColumns = async () => {
    await run('down'); // tests run in random order: start from a clean slate (down is idempotent)
    // the schema as it was before C3a: entity tables without the region columns
    for (const t of ['users', 'orders', 'quarterly_rank_snapshots'])
      await ds.query(`ALTER TABLE "${t}" DROP COLUMN IF EXISTS "region_code"`);
    await ds.query('DROP TABLE IF EXISTS "regions" CASCADE');
  };
  const run = async (fn: 'up' | 'down') => {
    const qr = ds.createQueryRunner();
    try {
      await m[fn](qr);
    } finally {
      await qr.release();
    }
  };
  const insertOrder = (id: string, buyerId: string, region?: string) =>
    ds.query(
      `INSERT INTO orders (id, code, buyer_id, shop_id, status, subtotal, shipping_fee, total, currency, payment_method, shipping_address${region === undefined ? '' : ', region_code'})
       VALUES ($1, $2, $3, $4, 'PENDING', 10, 0, 10, 'TWD', 'BANK_TRANSFER', '{}'${region === undefined ? '' : ', $5'})`,
      [id, `O${id.slice(0, 8)}`, buyerId, randomUUID(), ...(region === undefined ? [] : [region])],
    );
  const failsWith = async (p: Promise<unknown>, re: RegExp) => {
    await expect(p).rejects.toThrow(re);
  };

  beforeAll(async () => {
    ds = await openScratchDb('t_regions_mig', {
      entities: [User, Order, QuarterlyRankSnapshot],
      synchronize: true,
    });
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_regions_mig');
  });

  it('backfills existing rows with TW, seeds four regions, and is idempotent (up twice)', async () => {
    await legacyColumns();
    const buyer = randomUUID();
    const orderId = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles) VALUES ($1, 'old@example.com', 'x', 'BUYER')`,
      [buyer],
    );
    await ds.query(
      `INSERT INTO orders (id, code, buyer_id, shop_id, status, subtotal, shipping_fee, total, currency, payment_method, shipping_address)
       VALUES ($1, 'OLD1', $2, $3, 'PENDING', 10, 0, 10, 'TWD', 'BANK_TRANSFER', '{}')`,
      [orderId, buyer, randomUUID()],
    );
    await ds.query(
      `INSERT INTO quarterly_rank_snapshots (period_key, user_id, mlm_rank, account_status, captured_at) VALUES ('2026Q2', $1, 0, 'ACTIVE', now())`,
      [buyer],
    );
    await run('up');
    await run('up');
    expect(
      await ds.query('SELECT code, iana_tz, enabled FROM regions ORDER BY code'),
    ).toEqual([
      { code: 'MY', iana_tz: 'Asia/Kuala_Lumpur', enabled: true },
      { code: 'SG', iana_tz: 'Asia/Singapore', enabled: true },
      { code: 'TW', iana_tz: 'Asia/Taipei', enabled: true },
      { code: 'VN', iana_tz: 'Asia/Ho_Chi_Minh', enabled: true },
    ]);
    expect(await ds.query('SELECT region_code FROM users WHERE id = $1', [buyer])).toEqual([
      { region_code: 'TW' },
    ]);
    expect(await ds.query('SELECT region_code FROM orders WHERE id = $1', [orderId])).toEqual([
      { region_code: 'TW' },
    ]);
    expect(
      await ds.query('SELECT region_code FROM quarterly_rank_snapshots WHERE user_id = $1', [buyer]),
    ).toEqual([{ region_code: 'TW' }]);
  });

  it('users default to TW, an order has NO default (a forgotten creation path fails: INV-G8), unknown regions are refused by the FK', async () => {
    await run('up'); // idempotent
    const u = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles) VALUES ($1, 'new@example.com', 'x', 'BUYER')`,
      [u],
    );
    expect(
      (await ds.query('SELECT region_code FROM users WHERE id = $1', [u]))[0],
    ).toEqual({ region_code: 'TW' });
    await failsWith(insertOrder(randomUUID(), u), /null value in column "region_code"/);
    await failsWith(insertOrder(randomUUID(), u, 'US'), /foreign key/i);
    await failsWith(insertOrder(randomUUID(), u, 'tw'), /foreign key/i);
    await insertOrder(randomUUID(), u, 'VN');
    await failsWith(
      ds.query(`UPDATE users SET region_code = 'US' WHERE id = $1`, [u]),
      /foreign key/i,
    );
    await failsWith(
      ds.query(`UPDATE users SET region_code = NULL WHERE id = $1`, [u]),
      /null value/,
    );
    await failsWith(
      ds.query(`DELETE FROM regions WHERE code = 'VN'`),
      /foreign key/i,
    );
  });

  it('INV-G2: orders.region_code cannot be changed (any value, even through a no-op-looking path), other columns still update', async () => {
    await run('up'); // idempotent
    const u = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles) VALUES ($1, 'g2@example.com', 'x', 'BUYER')`,
      [u],
    );
    const id = randomUUID();
    await insertOrder(id, u, 'VN');
    await failsWith(
      ds.query(`UPDATE orders SET region_code = 'TW' WHERE id = $1`, [id]),
      /orders\.region_code is immutable/,
    );
    await failsWith(
      ds.query(`UPDATE orders SET region_code = 'SG', status = 'PAID' WHERE id = $1`, [id]),
      /orders\.region_code is immutable/,
    );
    // the ORM path (save of a loaded entity, as the services do) keeps working while the region stays the same
    const repo = ds.getRepository(Order);
    const loaded = await repo.findOneByOrFail({ id });
    loaded.status = 'PAID' as never;
    await repo.save(loaded);
    // the same value written again is not a change
    await ds.query(`UPDATE orders SET region_code = 'VN', note = 'n' WHERE id = $1`, [id]);
    expect(
      (await ds.query('SELECT region_code, status, note FROM orders WHERE id = $1', [id]))[0],
    ).toEqual({ region_code: 'VN', status: 'PAID', note: 'n' });
    // a changing save through the ORM is refused too
    loaded.regionCode = 'TW';
    await expect(repo.save(loaded)).rejects.toThrow(/immutable/);
    // a disabled region keeps its orders readable and untouched
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'VN'`);
    expect(
      (await ds.query('SELECT region_code FROM orders WHERE id = $1', [id]))[0],
    ).toEqual({ region_code: 'VN' });
    await ds.query(`UPDATE regions SET enabled = true WHERE code = 'VN'`);
  });

  it('down removes everything, up works again after down (revert and re-run)', async () => {
    await run('down');
    await run('down'); // idempotent
    const cols = await ds.query(
      `SELECT table_name FROM information_schema.columns WHERE column_name = 'region_code' AND table_schema = current_schema()`,
    );
    expect(cols).toEqual([]);
    expect(
      await ds.query(`SELECT to_regclass('regions') AS r`),
    ).toEqual([{ r: null }]);
    expect(
      await ds.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'trg_orders_region_immutable' AND tgrelid = to_regclass('orders')`),
    ).toEqual([]);
    expect(
      await ds.query(`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'orders_region_immutable' AND n.nspname = current_schema()`),
    ).toEqual([]);
    await run('up');
    expect(await ds.query('SELECT count(*)::int AS n FROM regions')).toEqual([{ n: 4 }]);
  });

  it('keeps an already enabled / disabled flag when the migration runs again (seed does not overwrite)', async () => {
    await run('up'); // idempotent
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'SG'`);
    await run('up');
    expect(
      (await ds.query(`SELECT enabled FROM regions WHERE code = 'SG'`))[0],
    ).toEqual({ enabled: false });
  });
});
