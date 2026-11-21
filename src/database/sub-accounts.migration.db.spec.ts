import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SUB_ACCOUNT_ENTITIES } from '../common/testing/sub-accounts-kit';
import { dropScratchDb, openScratchDb, scratchSchemaOf } from '../common/testing/scratch-db';
import { SubAccounts1724820000000 } from './migrations/1724820000000-SubAccounts';
import { subAccountsAfterSync } from './sub-accounts-sync-guard';

/** C4 migration on real Postgres: idempotent, legacy rows backfilled, robust on a sync-shaped database, reversible. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('SubAccounts migration (C4, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  const up = async () => {
    const qr = ds.createQueryRunner();
    await new SubAccounts1724820000000().up(qr);
    await qr.release();
  };
  const down = async () => {
    const qr = ds.createQueryRunner();
    await new SubAccounts1724820000000().down(qr);
    await qr.release();
  };
  const schema = () => scratchSchemaOf(ds)!;
  const constraints = async () =>
    (
      await ds.query(
        `SELECT conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname IN ('users', 'sub_account_invites') AND conname ~ '^(chk_users_|fk_users_(parent|root)|fk_sub_account|chk_sub_account|pk_sub_account)'
          ORDER BY conname`,
        [schema()],
      )
    ).map((r: { conname: string }) => r.conname);
  const triggers = async () =>
    (
      await ds.query(
        `SELECT tgname FROM pg_trigger tg JOIN pg_class t ON t.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname = 'users' AND tgname LIKE 'trg_users_%' ORDER BY tgname`,
        [schema()],
      )
    ).map((r: { tgname: string }) => r.tgname);
  const indexes = async () =>
    (
      await ds.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname IN ('idx_users_parent_account_id','idx_users_pending_activation_created','idx_users_root_account_id','uq_sub_account_invites_token_hash','idx_sub_account_invites_parent_status') ORDER BY 1`,
        [schema()],
      )
    ).map((r: { indexname: string }) => r.indexname);

  const EXPECTED_CONSTRAINTS = [
    'chk_sub_account_invites_status',
    'chk_users_not_own_parent',
    'chk_users_sub_account_count',
    'fk_sub_account_invites_parent',
    'fk_users_parent_account',
    'fk_users_root_account',
    'pk_sub_account_invites',
  ];
  const EXPECTED_TRIGGERS = ['trg_users_account_tree_immutable', 'trg_users_fill_root_account'];
  const EXPECTED_INDEXES = [
    'idx_sub_account_invites_parent_status',
    'idx_users_parent_account_id',
    'idx_users_pending_activation_created',
    'idx_users_root_account_id',
    'uq_sub_account_invites_token_hash',
  ];

  beforeEach(async () => {
    ds = await openScratchDb('t_subacc_mig', { entities: SUB_ACCOUNT_ENTITIES, synchronize: true });
  });
  afterEach(async () => {
    await dropScratchDb(ds, 't_subacc_mig');
  });

  it('up on a sync-shaped database, twice: every constraint, index and trigger exists exactly once', async () => {
    // the sync created the columns (entity) and its own CHECKs / indexes under the same names; the FKs and triggers are the migration's
    await up();
    await up();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    expect(await triggers()).toEqual(EXPECTED_TRIGGERS);
    expect(await indexes()).toEqual(EXPECTED_INDEXES);
  });

  it('legacy rows (no root, no counter) are backfilled: root = itself, counter 0, nobody has a parent', async () => {
    await up();
    await down(); // a pre-C4 database
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) {
      await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, $2, 'x', 'BUYER')`, [id, `${id}@x.io`]);
    }
    await up();
    const rows = await ds.query('SELECT id, root_account_id, parent_account_id, sub_account_count FROM users');
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r).toEqual({ id: r.id, root_account_id: r.id, parent_account_id: null, sub_account_count: 0 });
    }
    // and the triggers guard them from now on
    await expect(ds.query('UPDATE users SET root_account_id = $1 WHERE id = $2', [ids[1], ids[0]])).rejects.toThrow(/immutable/);
  });

  it('down removes everything it added (and leaves the users rows); down/up gives the same set', async () => {
    await up();
    await down();
    expect(await constraints()).toEqual([]);
    expect(await triggers()).toEqual([]);
    expect(await indexes().then((x) => x.filter((n) => n !== 'idx_users_parent_account_id' && n !== 'idx_users_root_account_id' && n !== 'idx_users_pending_activation_created'))).toEqual([]);
    expect(await ds.query(`SELECT to_regclass('sub_account_invites') AS t`)).toEqual([{ t: null }]);
    const cols = await ds.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'users' AND column_name IN ('parent_account_id','root_account_id','sub_account_count')`,
      [schema()],
    );
    expect(cols).toEqual([]);
    await down(); // idempotent
    await up();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    expect(await triggers()).toEqual(EXPECTED_TRIGGERS);
  });

  it('dev sync on a migrated database drops only the FKs; the after-sync guard restores them (triggers and CHECKs survive)', async () => {
    await up();
    await ds.synchronize();
    const afterSync = await constraints();
    expect(afterSync).not.toContain('fk_users_parent_account');
    expect(afterSync).not.toContain('fk_users_root_account');
    expect(afterSync).not.toContain('fk_sub_account_invites_parent');
    expect(afterSync).toEqual(expect.arrayContaining(['chk_users_not_own_parent', 'chk_users_sub_account_count', 'chk_sub_account_invites_status']));
    expect(await triggers()).toEqual(EXPECTED_TRIGGERS);
    await subAccountsAfterSync(ds);
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    expect(await indexes()).toEqual(EXPECTED_INDEXES);
  });

  it('the constraints come from the MIGRATION alone (down then up removes every entity-made copy first): unique token hash, no own parent, CHECK counter, restricted owner FK', async () => {
    await down(); // drops the columns, the table and every constraint the entity sync had made
    await up();
    // the sweep's partial index is the migration's own (the entity declares the same name, which the down removed)
    expect(await indexes()).toEqual(EXPECTED_INDEXES);
    const id = randomUUID();
    const ins = (uid: string, parent: string | null) =>
      ds.query(`INSERT INTO users (id, email, password_hash, roles, parent_account_id) VALUES ($1, $2, 'x', 'BUYER', $3)`, [uid, `${uid}@x.io`, parent]);
    await expect(ins(id, id)).rejects.toThrow(/chk_users_not_own_parent/);
    const owner = randomUUID();
    await ins(owner, null);
    const kid = randomUUID();
    await ins(kid, owner);
    await expect(ds.query('DELETE FROM users WHERE id = $1', [owner])).rejects.toThrow(/fk_users_parent_account|fk_users_root_account|foreign key/);
    await expect(ds.query('UPDATE users SET sub_account_count = -1 WHERE id = $1', [owner])).rejects.toThrow(/chk_users_sub_account_count/);
    const inv = (h: string) =>
      ds.query(`INSERT INTO sub_account_invites (parent_id, token_hash, created_by, expires_at) VALUES ($1, $2, $1, now() + interval '1 day')`, [owner, h]);
    await inv('a'.repeat(64));
    await expect(inv('a'.repeat(64))).rejects.toThrow(/uq_sub_account_invites_token_hash|duplicate key/);
    await expect(
      ds.query(`INSERT INTO sub_account_invites (parent_id, token_hash, created_by, expires_at, status) VALUES ($1, 'b', $1, now(), 'NOPE')`, [owner]),
    ).rejects.toThrow(/chk_sub_account_invites_status/);
  });

  it('after the migration: FKs refuse a missing owner / root; the invite status is checked; a user insert gets a root', async () => {
    await up();
    await expect(
      ds.query(`INSERT INTO users (id, email, password_hash, roles, parent_account_id) VALUES ($1, 'z@x.io', 'x', 'BUYER', $2)`, [randomUUID(), randomUUID()]),
    ).rejects.toThrow(/fk_users_parent_account|violates foreign key/);
    await expect(
      ds.query(`INSERT INTO sub_account_invites (parent_id, token_hash, created_by, expires_at, status) VALUES ($1, 'h', $1, now(), 'WHATEVER')`, [randomUUID()]),
    ).rejects.toThrow();
    const id = randomUUID();
    await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, 'ok@x.io', 'x', 'BUYER')`, [id]);
    expect((await ds.query('SELECT root_account_id FROM users WHERE id = $1', [id]))[0].root_account_id).toBe(id);
  });
});
