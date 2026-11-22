import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  dropScratchDb,
  openScratchDb,
} from '../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../database/migrations/1724810000000-CountryRegions';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../infra/logging/audit-log.repository';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { QuarterlyRankSnapshot } from '../commission/entities/quarterly-rank-snapshot.entity';
import { Order } from '../orders/entities/order.entity';
import { Region } from '../regions/entities/region.entity';
import { RegionsService } from '../regions/regions.service';
import { User } from './entities/user.entity';
import { UsersProfileService } from './users-profile.service';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

/** C3a: a user changes the region he is in (real Postgres): audit, no-op, validation, old orders untouched, races. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('user region change (C3a, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let svc: UsersProfileService;

  const mkUser = async (email = `u${randomUUID().slice(0, 8)}@example.com`) => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles) VALUES ($1, $2, 'x', 'BUYER')`,
      [id, email],
    );
    return id;
  };
  const regionOf = async (id: string) =>
    (await ds.query('SELECT region_code FROM users WHERE id = $1', [id]))[0]
      .region_code as string;
  const audits = async (id: string, expected?: number) => {
    // the logger persists in the background: bounded poll until the expected count shows up
    let rows: Array<{ meta: { from: string; to: string }; actor_id: string; action: string }> = [];
    for (let i = 0; i < 100; i += 1) {
      rows = await ds.query(
        `SELECT action, actor_id, meta FROM audit_logs WHERE resource_id = $1 AND action = 'user.region.change' ORDER BY ts`,
        [id],
      );
      if (expected === undefined || rows.length >= expected) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    return rows;
  };

  beforeAll(async () => {
    ds = await openScratchDb('t_user_region', {
      entities: [User, Order, QuarterlyRankSnapshot, Region, AuditLog],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new CountryRegions1724810000000().up(qr); // seed + FK + trigger on the synchronised tables
    await qr.release();
    const audit = new AuditLogger(
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
      new AuditLogRepository(ds.getRepository(AuditLog)),
      ds,
    );
    const users = new UsersService(new UsersRepository(ds.getRepository(User)));
    const regions = new RegionsService(ds.getRepository(Region));
    svc = new UsersProfileService(
      users,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      audit,
      {} as never,
      regions,
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_user_region');
  });

  it('a new user is in TW; choosing VN returns the profile with regionCode and writes one audit row {from, to}', async () => {
    const id = await mkUser();
    expect(await regionOf(id)).toBe('TW');
    const r = await svc.updateRegion(id, 'VN');
    expect((r.data as { regionCode: string }).regionCode).toBe('VN');
    expect(await regionOf(id)).toBe('VN');
    const rows = await audits(id, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toEqual({ from: 'TW', to: 'VN' });
    expect(rows[0].actor_id).toBe(id);
  });

  it('lower case input is accepted and stored upper case', async () => {
    const id = await mkUser();
    await svc.updateRegion(id, ' sg ');
    expect(await regionOf(id)).toBe('SG');
  });

  it('the same region again changes nothing and writes no audit row', async () => {
    const id = await mkUser();
    await svc.updateRegion(id, 'MY');
    const again = await svc.updateRegion(id, 'MY');
    expect(again.message).toBe('Region unchanged');
    await svc.updateRegion(id, 'TW'); // a later real change proves the logger is alive, and ends the wait
    const rows = await audits(id, 2);
    expect(rows.map((x) => x.meta)).toEqual([
      { from: 'TW', to: 'MY' },
      { from: 'MY', to: 'TW' },
    ]);
  });

  it.each(['US', 'us', '', '   ', 'XX', 'TWN'])(
    'region %p is refused with REGION_INVALID, the user keeps his region and nothing is audited',
    async (bad) => {
      const id = await mkUser();
      await svc.updateRegion(id, 'VN');
      await expect(svc.updateRegion(id, bad)).rejects.toMatchObject({
        code: ErrorCode.REGION_INVALID,
      });
      expect(await regionOf(id)).toBe('VN');
      expect(await audits(id, 1)).toHaveLength(1);
    },
  );

  it('a switched-off region is refused; switching it on again allows it', async () => {
    const id = await mkUser();
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'MY'`);
    try {
      await expect(svc.updateRegion(id, 'MY')).rejects.toMatchObject({
        code: ErrorCode.REGION_INVALID,
      });
      expect(await regionOf(id)).toBe('TW');
    } finally {
      await ds.query(`UPDATE regions SET enabled = true WHERE code = 'MY'`);
    }
    await svc.updateRegion(id, 'MY');
    expect(await regionOf(id)).toBe('MY');
  });

  it('a deleted or unknown user is a 404 and nothing is written', async () => {
    const id = await mkUser();
    await ds.query(`UPDATE users SET status = 'DELETED' WHERE id = $1`, [id]);
    await expect(svc.updateRegion(id, 'VN')).rejects.toMatchObject({
      status: 404,
    });
    await expect(svc.updateRegion(randomUUID(), 'VN')).rejects.toMatchObject({
      status: 404,
    });
    expect(await regionOf(id)).toBe('TW');
  });

  it('INV-G10: changing the region does not change any order the user already placed', async () => {
    const id = await mkUser();
    const orders = [randomUUID(), randomUUID(), randomUUID()];
    const regions = ['TW', 'VN', 'SG'];
    for (let i = 0; i < orders.length; i += 1) {
      await ds.query(
        `INSERT INTO orders (id, code, buyer_id, shop_id, status, subtotal, shipping_fee, total, currency, payment_method, shipping_address, region_code)
         VALUES ($1, $2, $3, $4, 'PENDING', 10, 0, 10, 'TWD', 'BANK_TRANSFER', '{}', $5)`,
        [orders[i], `O${orders[i].slice(0, 8)}`, id, randomUUID(), regions[i]],
      );
    }
    const snap = () =>
      ds.query(
        `SELECT id, region_code, status, total, updated_at FROM orders WHERE buyer_id = $1 ORDER BY id`,
        [id],
      );
    const before = await snap();
    for (const to of ['MY', 'VN', 'TW', 'SG']) await svc.updateRegion(id, to);
    expect(await snap()).toEqual(before);
  });

  it('code review minor 1: a stale whole-entity save (loaded before the PATCH, saved after) does NOT revert the region, and still saves its own change', async () => {
    const id = await mkUser();
    const users = ds.getRepository(User);
    const stale = await users.findOneByOrFail({ id }); // region TW in memory
    await svc.updateRegion(id, 'VN'); // the user moves meanwhile
    stale.fullName = 'Changed by an admin flow';
    stale.status = 'LOCKED' as never;
    await users.save(stale); // what users.repository.save / admin-staff / platform-staff do
    const row = (await ds.query('SELECT region_code, full_name, status FROM users WHERE id = $1', [id]))[0];
    expect(row).toEqual({ region_code: 'VN', full_name: 'Changed by an admin flow', status: 'LOCKED' });
    // the repository-level save used by the admin flows behaves the same
    const repo = new UsersRepository(users);
    const stale2 = await users.findOneByOrFail({ id });
    await svc.updateRegion(id, 'SG');
    stale2.fullName = 'again';
    await repo.save(stale2);
    expect(await regionOf(id)).toBe('SG');
    // and a brand-new user can still be inserted in a chosen region
    const created = await repo.insert({ email: 'new-sg@example.com', passwordHash: 'x', roles: ['BUYER' as never], regionCode: 'MY' });
    expect(await regionOf(created.id)).toBe('MY');
  });

  it('race: 24 concurrent changes of one user end at the stored value and the audit rows form one unbroken chain', async () => {
    const id = await mkUser();
    const targets = ['VN', 'MY', 'SG', 'TW'];
    const settled = await Promise.all(
      Array.from({ length: 24 }, (_, i) => svc.updateRegion(id, targets[i % 4])),
    );
    expect(settled).toHaveLength(24);
    const final = await regionOf(id);
    const changes = settled.filter((r) => r.message === 'Region updated successfully').length;
    const rows = await audits(id, changes);
    expect(rows).toHaveLength(changes);
    // walk the chain from the initial value: every row must be used exactly once and the walk must end at the row value
    const pool = rows.map((r) => r.meta);
    let at = 'TW';
    while (pool.length) {
      const k = pool.findIndex((m) => m.from === at);
      expect(k).toBeGreaterThanOrEqual(0);
      at = pool[k].to;
      pool.splice(k, 1);
    }
    expect(at).toBe(final);
  });

  it('race: 12 concurrent requests for the same new region write exactly one audit row', async () => {
    const id = await mkUser();
    await Promise.all(Array.from({ length: 12 }, () => svc.updateRegion(id, 'VN')));
    await svc.updateRegion(id, 'TW'); // ends the wait with a known second row
    const rows = await audits(id, 2);
    expect(rows.map((r) => r.meta)).toEqual([
      { from: 'TW', to: 'VN' },
      { from: 'VN', to: 'TW' },
    ]);
  });
});
