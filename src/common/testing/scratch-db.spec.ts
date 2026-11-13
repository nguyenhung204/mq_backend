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
});
