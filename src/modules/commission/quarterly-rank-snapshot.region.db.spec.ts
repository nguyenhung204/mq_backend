import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  dropScratchDb,
  openScratchDb,
} from '../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../database/migrations/1724810000000-CountryRegions';
import { Order } from '../orders/entities/order.entity';
import { Region } from '../regions/entities/region.entity';
import { User } from '../users/entities/user.entity';
import { QuarterlyRankSnapshot } from './entities/quarterly-rank-snapshot.entity';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';

/** C3a: the end-of-quarter rank snapshot stores the region each user had chosen when it was taken (real DB). */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('rank snapshot records the user region (C3a, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let job: QuarterlyGlobalFundJob;

  const mkUser = async (region: string) => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles, region_code, mlm_rank) VALUES ($1, $2, 'x', 'BUYER', $3, 2)`,
      [id, `u${id.slice(0, 8)}@example.com`, region],
    );
    return id;
  };
  const rows = async (period: string) =>
    (await ds.query(
      `SELECT user_id, region_code FROM quarterly_rank_snapshots WHERE period_key = $1`,
      [period],
    )) as Array<{ user_id: string; region_code: string }>;

  beforeAll(async () => {
    ds = await openScratchDb('t_rank_snap_region', {
      entities: [User, Order, Region, QuarterlyRankSnapshot],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new CountryRegions1724810000000().up(qr);
    await qr.release();
    job = new QuarterlyGlobalFundJob(
      {} as never,
      ds.getRepository(User),
      {} as never,
      {} as never,
      {} as never,
      ds.getRepository(QuarterlyRankSnapshot),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_rank_snap_region');
  });

  it('each snapshot row carries the region of its user at capture time; a later region change leaves it alone; a re-run does not rewrite it', async () => {
    const tw = await mkUser('TW');
    const vn = await mkUser('VN');
    const sg = await mkUser('SG');
    const first = await job.ensureRankSnapshot('2026Q3');
    expect(first.map((r) => [r.userId, r.regionCode]).sort()).toEqual(
      [[tw, 'TW'], [vn, 'VN'], [sg, 'SG']].sort(),
    );
    const stored = await rows('2026Q3');
    expect(Object.fromEntries(stored.map((r) => [r.user_id, r.region_code]))).toEqual({
      [tw]: 'TW',
      [vn]: 'VN',
      [sg]: 'SG',
    });
    // the user moves right after the capture: the snapshot keeps the region he had (D-C3-2b)
    await ds.query(`UPDATE users SET region_code = 'MY' WHERE id = $1`, [vn]);
    await job.ensureRankSnapshot('2026Q3');
    expect(
      Object.fromEntries((await rows('2026Q3')).map((r) => [r.user_id, r.region_code]))[vn],
    ).toBe('VN');
    // the next quarter's snapshot sees the new region
    await job.ensureRankSnapshot('2026Q4');
    expect(
      Object.fromEntries((await rows('2026Q4')).map((r) => [r.user_id, r.region_code]))[vn],
    ).toBe('MY');
  });
});
