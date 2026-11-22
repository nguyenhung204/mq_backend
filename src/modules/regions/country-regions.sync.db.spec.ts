import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  dropScratchDb,
  openScratchDb,
} from '../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../database/migrations/1724810000000-CountryRegions';
import {
  regionsAfterSync,
  regionsBeforeSync,
} from '../../database/region-sync-guard';
import { QuarterlyRankSnapshot } from '../commission/entities/quarterly-rank-snapshot.entity';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { Region } from './entities/region.entity';

/**
 * C3a F2 / F3 / M1 on real Postgres, for a database the ENTITY SYNC has touched (TYPEORM_SYNC=true in dev, and the shape of
 * every spec schema): the migration still leaves every guard in place, and the dev boot sequence
 * (guard, sync, guard, migrations) works on a database that already holds orders.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('country regions on a sync-shaped database (C3a, real DB)', () => {
  jest.setTimeout(120000);
  const entities = [User, Order, QuarterlyRankSnapshot, Region];
  let ds: DataSource;
  const m = () => new CountryRegions1724810000000();
  const up = async () => {
    const qr = ds.createQueryRunner();
    try {
      await m().up(qr);
    } finally {
      await qr.release();
    }
  };

  const constraints = async () => {
    const rows = await ds.query(
      `SELECT conname FROM pg_constraint
       WHERE conrelid IN (to_regclass('regions'), to_regclass('users'), to_regclass('orders'), to_regclass('quarterly_rank_snapshots'))
         AND conname IN ('pk_regions','chk_regions_code','fk_users_region','fk_orders_region','fk_quarterly_rank_snapshots_region')`,
    );
    return rows.map((r: { conname: string }) => r.conname).sort();
  };
  const ALL = [
    'chk_regions_code',
    'fk_orders_region',
    'fk_quarterly_rank_snapshots_region',
    'fk_users_region',
    'pk_regions',
  ];
  const indexExists = async () =>
    (
      await ds.query(
        `SELECT 1 FROM pg_indexes WHERE indexname = 'idx_orders_region_code' AND schemaname = current_schema()`,
      )
    ).length === 1;
  const triggerExists = async () =>
    (
      await ds.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'trg_orders_region_immutable' AND tgrelid = to_regclass('orders')`,
      )
    ).length === 1;
  const mkOrder = (buyer: string, region?: string) =>
    ds.query(
      `INSERT INTO orders (id, code, buyer_id, shop_id, status, subtotal, shipping_fee, total, currency, payment_method, shipping_address${region ? ', region_code' : ''})
       VALUES ($1, $2, $3, $4, 'PENDING', 10, 0, 10, 'TWD', 'BANK_TRANSFER', '{}'${region ? ', $5' : ''})`,
      [randomUUID(), `O${randomUUID().slice(0, 8)}`, buyer, randomUUID(), ...(region ? [region] : [])],
    );

  beforeEach(async () => {
    ds = await openScratchDb('t_regions_sync', { entities, synchronize: true });
  });
  afterEach(async () => {
    await dropScratchDb(ds, 't_regions_sync');
  });

  it('F3: after the sync built the tables, the migration leaves the CHECK, the PK name, the three FKs, the index and the trigger; up twice changes nothing', async () => {
    await up();
    expect(await constraints()).toEqual(ALL);
    expect(await indexExists()).toBe(true);
    expect(await triggerExists()).toBe(true);
    await up();
    expect(await constraints()).toEqual(ALL);
    // the CHECK really refuses a malformed code, the FK really refuses an unknown one
    await expect(
      ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('vn2', 'x', 'Asia/Tokyo')`),
    ).rejects.toThrow(/chk_regions_code|check/i);
    const u = randomUUID();
    await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, 'a@b.co', 'x', 'BUYER')`, [u]);
    await expect(mkOrder(u, 'US')).rejects.toThrow(/foreign key/i);
  });

  it('F3: a table with a TypeORM-named PK and no CHECK (older sync shape) is normalised by the migration', async () => {
    await ds.query(`ALTER TABLE regions DROP CONSTRAINT IF EXISTS chk_regions_code`);
    const pk = (
      await ds.query(
        `SELECT conname FROM pg_constraint WHERE conrelid = to_regclass('regions') AND contype = 'p'`,
      )
    )[0].conname as string;
    await ds.query(`ALTER TABLE regions RENAME CONSTRAINT "${pk}" TO "PK_something_else"`);
    await up();
    expect(await constraints()).toEqual(ALL);
  });

  it('F3: down then up on a sync-shaped database gives the same constraint set', async () => {
    await up();
    const qr = ds.createQueryRunner();
    await m().down(qr);
    await qr.release();
    expect(await constraints()).toEqual([]);
    // the entity sync recreates the table and columns, as it would in dev
    await ds.synchronize();
    await up();
    expect(await constraints()).toEqual(ALL);
    expect(await indexExists()).toBe(true);
  });

  it('F2: a sync run on an already migrated database drops the FKs; the after-sync guard puts them back (CHECK, index and PK name survive the sync)', async () => {
    await up();
    await ds.synchronize();
    const afterSync = await constraints();
    expect(afterSync).toEqual(expect.arrayContaining(['chk_regions_code', 'pk_regions'])); // declared on the entity
    expect(afterSync).not.toContain('fk_orders_region'); // not declared: the sync removes it
    expect(await indexExists()).toBe(true);
    await regionsAfterSync(ds);
    expect(await constraints()).toEqual(ALL);
  });

  it('M1: a database that already holds orders and lacks region_code: the plain sync fails, the guarded boot (guard, sync, guard) works and backfills TW', async () => {
    // pre-C3 shape with data
    for (const t of ['users', 'orders', 'quarterly_rank_snapshots'])
      await ds.query(`ALTER TABLE "${t}" DROP COLUMN IF EXISTS "region_code"`);
    await ds.query('DROP TABLE IF EXISTS "regions" CASCADE');
    const buyer = randomUUID();
    await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, 'old@b.co', 'x', 'BUYER')`, [buyer]);
    await ds.query(
      `INSERT INTO orders (id, code, buyer_id, shop_id, status, subtotal, shipping_fee, total, currency, payment_method, shipping_address)
       VALUES ($1, 'OLD1', $2, $3, 'PENDING', 10, 0, 10, 'TWD', 'BANK_TRANSFER', '{}')`,
      [randomUUID(), buyer, randomUUID()],
    );
    // 1. what the review found: the plain sync cannot add the NOT NULL column
    await expect(ds.synchronize()).rejects.toThrow(/null values|region_code/i);
    // 2. the guarded boot
    await regionsBeforeSync(ds);
    await ds.synchronize();
    await regionsAfterSync(ds);
    expect(await ds.query(`SELECT region_code FROM orders WHERE code = 'OLD1'`)).toEqual([{ region_code: 'TW' }]);
    expect(await constraints()).toEqual(ALL);
    // INV-G8 still holds: no DB default on orders, so an insert without a region fails
    await expect(mkOrder(buyer)).rejects.toThrow(/null value in column "region_code"/);
    expect(
      (await ds.query(`SELECT column_default FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'region_code' AND table_schema = current_schema()`))[0].column_default,
    ).toBeNull();
    // and the normal migration that runs next finds nothing left to do
    await up();
    expect(await constraints()).toEqual(ALL);
  });

  it('the before-sync guard does nothing on an empty database (the sync builds everything first) and on a migrated one', async () => {
    const empty = await openScratchDb('t_regions_sync_empty', { entities: [], synchronize: false });
    try {
      await regionsBeforeSync(empty);
      expect(await empty.query(`SELECT to_regclass('regions') AS r`)).toEqual([{ r: null }]);
    } finally {
      await dropScratchDb(empty, 't_regions_sync_empty');
    }
    await up();
    await regionsBeforeSync(ds);
    expect(await constraints()).toEqual(ALL);
  });
});
