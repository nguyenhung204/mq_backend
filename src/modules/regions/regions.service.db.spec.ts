import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  dropScratchDb,
  openScratchDb,
} from '../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../database/migrations/1724810000000-CountryRegions';
import { QuarterlyRankSnapshot } from '../commission/entities/quarterly-rank-snapshot.entity';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { Region } from './entities/region.entity';
import { normaliseRegionCode, RegionsService } from './regions.service';

/** C3a RegionsService against the real catalog table (F8: assertKnown, assertEnabled, clockFor). */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('RegionsService (C3a, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let svc: RegionsService;

  beforeAll(async () => {
    ds = await openScratchDb('t_regions_svc', {
      entities: [User, Order, QuarterlyRankSnapshot, Region],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new CountryRegions1724810000000().up(qr);
    await qr.release();
    svc = new RegionsService(ds.getRepository(Region));
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_regions_svc');
  });
  afterEach(async () => {
    await ds.query(`UPDATE regions SET enabled = true, iana_tz = CASE code WHEN 'TW' THEN 'Asia/Taipei' WHEN 'VN' THEN 'Asia/Ho_Chi_Minh' WHEN 'MY' THEN 'Asia/Kuala_Lumpur' ELSE 'Asia/Singapore' END`);
    await ds.query(`DELETE FROM regions WHERE code NOT IN ('TW','VN','MY','SG')`);
  });

  it('normaliseRegionCode: trims, upper-cases, accepts only 2-8 ASCII letters', () => {
    expect(normaliseRegionCode(' vn ')).toBe('VN');
    for (const bad of ['tw\u0000', '\u0000', 'ſg', 'ＶＮ', 'V1', 'T', 'TWTWTWTWT', '', 5, null, undefined, {}])
      expect(normaliseRegionCode(bad)).toBe('');
  });

  it('assertKnown returns a known region (also a switched-off one) and refuses an unknown or malformed code', async () => {
    expect((await svc.assertKnown('vn')).code).toBe('VN');
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'MY'`);
    expect((await svc.assertKnown('MY')).enabled).toBe(false);
    for (const bad of ['US', 'us', '', 'tw\u0000', null, 7]) {
      await expect(svc.assertKnown(bad)).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID, status: 400 });
    }
  });

  it('assertEnabled refuses a switched-off region and accepts it again when switched on', async () => {
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'SG'`);
    await expect(svc.assertEnabled('SG')).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
    await ds.query(`UPDATE regions SET enabled = true WHERE code = 'SG'`);
    expect((await svc.assertEnabled('sg')).code).toBe('SG');
  });

  it('list: all four, enabledOnly drops the switched-off', async () => {
    expect((await svc.list()).map((r) => r.code)).toEqual(['MY', 'SG', 'TW', 'VN']);
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'VN'`);
    expect((await svc.list({ enabledOnly: true })).map((r) => r.code)).toEqual(['MY', 'SG', 'TW']);
  });

  it('clockFor: a launch region with its launch zone gets the FIXED clock (TW +8 in 1974, VN +7), unknown refused', async () => {
    const tw = await svc.clockFor('TW');
    expect(tw.fixedOffsetMinutes).toBe(480);
    expect(tw.offsetMs(new Date('1974-07-01T00:00:00Z'))).toBe(8 * 3_600_000);
    expect((await svc.clockFor('vn')).fixedOffsetMinutes).toBe(420);
    await expect(svc.clockFor('US')).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
  });

  it('clockFor: a region added by inserting a row, or a launch region whose zone was changed, follows its IANA zone', async () => {
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('JP', 'Japan', 'Asia/Tokyo')`);
    const jp = await svc.clockFor('JP');
    expect(jp.fixedOffsetMinutes).toBeUndefined();
    expect(jp.offsetMs(new Date('2026-06-01T00:00:00Z'))).toBe(9 * 3_600_000);
    await ds.query(`UPDATE regions SET iana_tz = 'Asia/Tokyo' WHERE code = 'SG'`);
    expect((await svc.clockFor('SG')).fixedOffsetMinutes).toBeUndefined();
  });
});
