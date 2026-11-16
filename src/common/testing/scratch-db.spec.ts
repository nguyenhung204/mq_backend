import { dropScratchDb, openScratchDb, scratchSchemaOf } from './scratch-db';

const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('scratch-db helper', () => {
  jest.setTimeout(60000);

  it('gives every call its own schema and drops it on cleanup (N73)', async () => {
    const a = await openScratchDb('t_scratch');
    const b = await openScratchDb('t_scratch');
    const [sa, sb] = [scratchSchemaOf(a)!, scratchSchemaOf(b)!];
    expect(sa).not.toBe(sb);
    expect(sa).toContain(String(process.pid));
    await a.query('CREATE TABLE x(id int)');
    await b.query('CREATE TABLE x(id int)'); // same table name, no collision
    await dropScratchDb(a);
    const left = await b.query(`SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`, [sa]);
    expect(left).toHaveLength(0);
    await dropScratchDb(b);
  });

  it('still works when uuid-ossp already exists in public (F-R2-1)', async () => {
    const pre = await openScratchDb('t_scratch_ext');
    await pre.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA public');
    const ds = await openScratchDb('t_scratch_ext');
    const r = await ds.query('SELECT uuid_generate_v4() AS id');
    expect(r[0].id).toMatch(/^[0-9a-f-]{36}$/);
    await dropScratchDb(ds);
    await dropScratchDb(pre);
  });

  it('takes and releases its advisory lock on ONE session: nothing lingers, 8 parallel opens work', async () => {
    const dss = await Promise.all(Array.from({ length: 8 }, () => openScratchDb('t_scratch_par')));
    const probe = dss[0];
    // only sessions of THIS process (other jest processes on the same database may hold the key legitimately)
    const held = await probe.query(
      `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND l.objid = 7770001 AND a.application_name = $1`,
      [`mq-scratch-${process.pid}`],
    );
    expect(held).toEqual([{ n: 0 }]);
    await Promise.all(dss.map((d) => dropScratchDb(d)));
  });

  it('keeps pools small so parallel DB specs cannot exhaust max_connections', async () => {
    const ds = await openScratchDb('t_scratch_pool');
    expect((ds.options as { extra?: { max?: number } }).extra?.max).toBeLessThanOrEqual(4);
    await dropScratchDb(ds);
  });
});
