import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { spawn, ChildProcess } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { ErrorCode } from '../../common/errors/error-codes';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { openScratchDb, scratchSchemaOf, dropScratchDb } from '../../common/testing/scratch-db';
import {
  MONEY_ENTITIES, MoneyEnv, adminActor, balances, buildEnv, code, deferred, fund, globalViolations, oraclePointsCents, PEG, USD_PER_TWD, withdraw,
} from './wallet-money.fixture';

/**
 * ADVERSARIAL round 4, L1 (resolve(FAILED) refused on PROCESSING). Invariant H: a member never gets the points back AND the bank paid.
 * Source of truth = DB rows (payout status, wallet balances, wallet_transactions), never the response.
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);
const FAILED_409 = ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL;
const INVALID = ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS;
const admin = adminActor();
const ROOT = join(__dirname, '..', '..', '..');

(RUN_DB ? describe : describe.skip)('ADV4 L1 real races, SIGKILL, runbook SQL', () => {
  let ds0: DataSource;
  let ds: DataSource;
  let env: MoneyEnv;
  let schema: string;
  const children: ChildProcess[] = [];

  beforeAll(async () => {
    ds0 = await openScratchDb('walletl1kill', { entities: [...MONEY_ENTITIES, AuditLog], synchronize: true });
    schema = scratchSchemaOf(ds0)!;
    ds = new DataSource({
      type: 'postgres', url: process.env.TEST_DB_URL, schema, entities: [...MONEY_ENTITIES, AuditLog],
      extra: { max: 30, application_name: 'wallet-l1-kill-parent', options: `-c search_path=${schema},public` },
    } as never);
    await ds.initialize();
    env = buildEnv(ds);
  }, 60000);
  afterAll(async () => {
    for (const c of children) c.kill('SIGKILL');
    await ds.destroy();
    await dropScratchDb(ds0);
  });
  beforeEach(() => {
    env.gateway.calls.length = 0;
    env.gateway.mode = 'ok';
    env.gateway.gate = null;
    env.gateway.entered = deferred();
    env.audit.error.mockClear();
  });

  const row = async (id: string) => (await ds.query('SELECT status, gateway_ref FROM payout_requests WHERE id=$1', [id]))[0] as { status: string; gateway_ref: string | null };
  const txn = async (id: string, reason: string) => Number((await ds.query('SELECT count(*)::int c FROM wallet_transactions WHERE ref_id=$1 AND reason=$2', [id, reason]))[0].c);
  const inv = async () => expect(await globalViolations(ds, { pointsFor: (t) => oraclePointsCents(t, PEG, USD_PER_TWD) })).toEqual([]);
  const approved = async (funded = '40.00', amt = '30.00') => {
    const u = randomUUID();
    await fund(env, u, funded);
    const id = await withdraw(env, u, amt);
    await env.payouts.approve(admin, id);
    return { u, id };
  };
  const lockWaiters = async () => Number((await ds.query(`SELECT count(*)::int c FROM pg_stat_activity WHERE application_name='wallet-l1-kill-parent' AND wait_event_type='Lock'`))[0].c);
  const until = async (f: () => Promise<boolean>) => {
    for (let i = 0; i < 400; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error('until: timeout');
  };
  const spawnChild = async (id: string, mode: 'K1' | 'K2' | 'K3') => {
    const c = spawn('node', ['-r', 'ts-node/register/transpile-only', join(__dirname, '../../common/testing/wallet-l1-kill-child.ts'), schema, id, mode], { cwd: ROOT, env: process.env });
    children.push(c);
    let out = '';
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('child never READY: ' + out)), 90000);
      c.stdout!.on('data', (d) => { out += String(d); if (out.includes('READY')) { clearTimeout(t); res(); } });
      c.stderr!.on('data', (d) => { out += String(d); });
      c.on('exit', () => rej(new Error('child exited early: ' + out)));
    });
    return {
      kill: async () => { const ex = new Promise((r) => c.once('exit', r)); c.kill('SIGKILL'); await ex; },
    };
  };

  // ------------------------------------------------------------------ (a1) in-process race on a parked gateway, real PG, 30 connections
  const burst = async (mode: 'ok' | 'fail' | 'throw', completed: number) => {
    const { u, id } = await approved();
    env.gateway.mode = mode;
    env.gateway.gate = deferred();
    env.gateway.entered = deferred();
    const proc = code(env.payouts.process(admin, id));
    await env.gateway.entered.promise;
    const calls: Array<Promise<string>> = [];
    for (let i = 0; i < 8; i++) calls.push(code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'operator says failed' })));
    for (let i = 0; i < completed; i++) calls.push(code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: `OPS-${i}`, note: 'operator says paid' })));
    calls.push(code(env.payouts.reject(admin, id, 'reject during bank call')));
    calls.push(code(env.adjust.adjust(admin, { userId: u, amount: '-5.00', note: 'x' })));
    calls.push(code(env.adjust.adjust(admin, { userId: u, amount: '-20.00', note: 'x' }))); // 40 = 10 avail + 30 frozen: must not eat the frozen part
    const res = await Promise.all(calls);
    env.gateway.gate.resolve();
    return { u, id, res, p: await proc };
  };
  it.each([['ok', 0], ['fail', 0], ['throw', 0], ['ok', 2], ['throw', 2], ['fail', 2]] as const)('burst gateway=%s COMPLETED x%i (x6 rounds): never refund + bank paid', async (mode, completed) => {
    for (let k = 0; k < 6; k++) {
      const { u, id, res, p } = await burst(mode, completed);
      if (completed === 0) expect(res.slice(0, 8)).toEqual(Array(8).fill(FAILED_409));
      else expect(res.slice(0, 8).every((x) => ([FAILED_409, INVALID] as string[]).includes(x as string))).toBe(true); // COMPLETED may commit first
      expect(res[8 + completed]).toBe(INVALID); // reject
      expect(res[8 + completed + 2]).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      const r = await row(id);
      const rel = await txn(id, 'WITHDRAW_RELEASE');
      const comp = await txn(id, 'WITHDRAW_COMPLETE');
      if (mode === 'throw' && completed === 0) {
        expect(p).toBe('RAW:Error'); // gateway timeout: outcome unknown, stays PROCESSING, frozen
        expect(r.status).toBe('PROCESSING'); expect(rel + comp).toBe(0);
        expect(await balances(env, u)).toEqual({ avail: '5.00', frozen: '30.00' });
      } else if (mode === 'fail' && completed === 0) {
        expect(rel + comp).toBe(1);
        expect(p).toBe('OK');
        expect(r.status).toBe('PAY_FAILED'); expect(rel).toBe(1);
        expect(await balances(env, u)).toEqual({ avail: '35.00', frozen: '0.00' });
      } else if (completed > 0) {
        // operator COMPLETED (allowed): money considered paid. For mode=fail the bank said no: operator error, documented as such
        expect(rel + comp).toBe(1);
        expect(r.status).toBe('COMPLETED'); expect(rel).toBe(0);
        expect(await balances(env, u)).toEqual({ avail: '5.00', frozen: '0.00' });
      } else {
        expect(rel + comp).toBe(1);
        expect(r.status).toBe('COMPLETED'); expect(rel).toBe(0); expect(p).toBe('OK');
        expect(await balances(env, u)).toEqual({ avail: '5.00', frozen: '0.00' });
      }
      expect(env.gateway.calls.filter((c) => c === id)).toHaveLength(1);
    }
    await inv();
  }, 120000);

  // ------------------------------------------------------------------ (a2) real SIGKILL
  it('K1 SIGKILL inside the gateway call: PROCESSING stays; FAILED refused x3; COMPLETED w/o ref refused; reject/process/adjust refused; COMPLETED+ref ok once', async () => {
    const { u, id } = await approved();
    const ch = await spawnChild(id, 'K1');
    expect((await row(id)).status).toBe('PROCESSING');
    await ch.kill();
    expect(await row(id)).toEqual({ status: 'PROCESSING', gateway_ref: null });
    expect(await balances(env, u)).toEqual({ avail: '10.00', frozen: '30.00' });
    const f = await Promise.all([1, 2, 3].map(() => code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'bank no?' }))));
    expect(f).toEqual([FAILED_409, FAILED_409, FAILED_409]);
    expect(await code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', note: 'no ref given' }))).toBe(ErrorCode.PAYOUT_GATEWAY_REF_REQUIRED);
    expect(await code(env.payouts.reject(admin, id, 'x'))).toBe(INVALID);
    expect(await code(env.payouts.process(admin, id))).toBe(INVALID);
    expect(await code(env.payouts.approve(admin, id))).toBe(INVALID);
    expect(await code(env.adjust.adjust(admin, { userId: u, amount: '-11.00' }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
    expect(await txn(id, 'WITHDRAW_RELEASE')).toBe(0);
    const c = await Promise.all([1, 2].map(() => code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'BANK-1', note: 'bank paid' }))));
    expect(c).toEqual(['OK', 'OK']);
    expect(await balances(env, u)).toEqual({ avail: '10.00', frozen: '0.00' });
    expect(await txn(id, 'WITHDRAW_COMPLETE')).toBe(1);
    expect(await txn(id, 'WITHDRAW_RELEASE')).toBe(0);
    await inv();
  }, 120000);

  it('K2 SIGKILL after the bank paid, inside the open settlement tx (row lock held), with resolve(FAILED)/(COMPLETED) already waiting on the lock', async () => {
    const { u, id } = await approved();
    const ch = await spawnChild(id, 'K2');
    const base = await lockWaiters();
    const waiting = [
      code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'bank no?' })),
      code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'bank no?' })),
      code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'BANK-2', note: 'bank paid' })),
    ];
    await until(async () => (await lockWaiters()) >= base + 3);
    await ch.kill();
    const [f1, f2, c] = await Promise.all(waiting);
    expect([f1, f2].every((x) => ([FAILED_409, INVALID] as string[]).includes(x as string))).toBe(true);
    expect(c).toBe('OK');
    expect((await row(id)).status).toBe('COMPLETED');
    expect(await txn(id, 'WITHDRAW_COMPLETE')).toBe(1);
    expect(await txn(id, 'WITHDRAW_RELEASE')).toBe(0);
    expect(await balances(env, u)).toEqual({ avail: '10.00', frozen: '0.00' });
    await inv();
  }, 120000);

  it('K3 SIGKILL after the claim lock, before the claim commits: row stays APPROVED; resolve is not offered; process runs once afterwards', async () => {
    const { u, id } = await approved();
    const ch = await spawnChild(id, 'K3');
    const w = code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'racing the claim' }));
    await ch.kill();
    expect(await w).toBe(INVALID);
    expect((await row(id)).status).toBe('APPROVED');
    expect(await code(env.payouts.process(admin, id))).toBe('OK');
    expect(await code(env.payouts.process(admin, id))).toBe(INVALID);
    expect(env.gateway.calls).toEqual([id]);
    expect(await balances(env, u)).toEqual({ avail: '10.00', frozen: '0.00' });
    await inv();
  }, 120000);

  // ------------------------------------------------------------------ (a3) runbook SQL, verbatim from docs/deployment.md
  const doc = readFileSync(join(ROOT, 'docs', 'deployment.md'), 'utf8');
  const section = doc.slice(doc.indexOf('### Payout sent to the bank cannot be marked FAILED'));
  const step = (n: number) => {
    const lines = section.split('\n');
    const at = lines.findIndex((l) => l.startsWith(`  ${n}. `));
    expect(at).toBeGreaterThanOrEqual(0);
    // step 3 carries its statement on the next (indented) line; the others on the step line itself
    const text = n === 3 ? lines[at + 1] : lines[at];
    return [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  };
  const runbook = async (id: string, userId: string, amount: string) => {
    const sub = (s: string) => s.replace(/<payout id>/g, id).replace(/<user id>/g, userId).replace(/<amount>/g, amount)
      .replace(/<your user id>/g, '00000000-0000-4000-8000-0000000000aa').replace(/<your email>/g, 'eng@x.io').replace(/<ticket[^>]*>/g, 'TICKET-1 bank confirmed none, second person Bob');
    const qr = ds.createQueryRunner();
    const out: Record<string, unknown> = {};
    try {
      out.s1 = await qr.query(sub(step(1)[0]));
      out.s2 = await qr.query(sub(step(2)[0]));
      out.s3 = await qr.query(sub(step(3)[0]));
      // step 3 of the runbook moves the funds AND writes the ledger row in one statement: nothing to add by hand
      out.s4 = await qr.query(sub(step(4)[0]));
    } catch (e) {
      await qr.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { await qr.release(); }
    return out;
  };
  it('runbook 2b executed verbatim after a real SIGKILL: wallet, tx rows, status, audit correct; invariants hold; later resolve cannot undo it', async () => {
    const { u, id } = await approved();
    const ch = await spawnChild(id, 'K1');
    await ch.kill();
    const sel = (await ds.query(`SELECT id, user_id, amount, fiat_amount, status, gateway_ref, processed_at FROM payout_requests WHERE status IN ('PROCESSING','PAID_UNRECONCILED') ORDER BY processed_at;`)) as unknown[];
    expect(sel.length).toBeGreaterThan(0); // section-13 step 1 query is valid against the schema
    const before = await balances(env, u);
    await runbook(id, u, '30.00');
    const r = await row(id);
    expect(r.status).toBe('PAY_FAILED');
    expect(await balances(env, u)).toEqual({ avail: String(Number(before.avail) + 30) + '.00', frozen: '0.00' });
    expect(await txn(id, 'WITHDRAW_RELEASE')).toBe(1);
    expect(Number((await ds.query(`SELECT count(*)::int c FROM audit_logs WHERE action='admin.wallet.payout.manual_release' AND resource_id=$1`, [id]))[0].c)).toBe(1);
    const pr = (await ds.query('SELECT rejection_reason FROM payout_requests WHERE id=$1', [id]))[0].rejection_reason;
    expect(pr).toBe('The bank transfer could not be completed. Your points were returned to your available balance.');
    await inv();
    expect(await code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'LATE', note: 'late bank' }))).toBe(INVALID);
    expect(await code(env.payouts.process(admin, id))).toBe(INVALID);
    await inv();
  }, 120000);

  it('runbook while process() is still parked at the gateway (precondition violated): late bank success is only flagged, wallet stays released => double payment is possible ONLY via the precondition', async () => {
    const { u, id } = await approved();
    env.gateway.gate = deferred();
    env.gateway.entered = deferred();
    const proc = env.payouts.process(admin, id);
    await env.gateway.entered.promise;
    await runbook(id, u, '30.00');
    env.gateway.gate.resolve();
    const out = await proc;
    expect(out.message).toMatch(/already been resolved manually/);
    expect(await balances(env, u)).toEqual({ avail: '40.00', frozen: '0.00' });
    expect(env.audit.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.wallet.payout.paid_after_manual_resolve' }));
    expect(env.gateway.calls).toEqual([id]); // bank was called and paid, points are back: guarded only by the written precondition
    await inv();
  }, 60000);

  // ------------------------------------------------------------------ (b) deterministic probes for mutants
  it('MUT-read-outside-lock: status flips APPROVED->PROCESSING while resolve(FAILED) waits for the row lock: still 409, nothing released', async () => {
    const { u, id } = await approved();
    const qr = ds.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    await qr.query('SELECT id FROM payout_requests WHERE id=$1 FOR UPDATE', [id]);
    const base = await lockWaiters();
    const w = code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'stale snapshot probe' }));
    await until(async () => (await lockWaiters()) >= base + 1);
    await qr.query(`UPDATE payout_requests SET status='PROCESSING' WHERE id=$1`, [id]);
    await qr.commitTransaction();
    await qr.release();
    expect(await w).toBe(FAILED_409);
    expect(await txn(id, 'WITHDRAW_RELEASE')).toBe(0);
    expect(await balances(env, u)).toEqual({ avail: '10.00', frozen: '30.00' });
    await inv();
  }, 30000);

  it('MUT-order: PROCESSING + gateway_ref set (SQL-only state) and PAID_UNRECONCILED answer PAYOUT_PAID_CANNOT_FAIL, not the L1 code', async () => {
    const a = await approved();
    await ds.query(`UPDATE payout_requests SET status='PROCESSING', gateway_ref='REF-X' WHERE id=$1`, [a.id]);
    expect(await code(env.payouts.resolve(admin, a.id, { outcome: 'FAILED', note: 'ref present' }))).toBe(ErrorCode.PAYOUT_PAID_CANNOT_FAIL);
    await ds.query(`UPDATE payout_requests SET status='PAID_UNRECONCILED' WHERE id=$1`, [a.id]);
    expect(await code(env.payouts.resolve(admin, a.id, { outcome: 'FAILED', note: 'unreconciled' }))).toBe(ErrorCode.PAYOUT_PAID_CANNOT_FAIL);
    expect(await code(env.payouts.resolve(admin, a.id, { outcome: 'COMPLETED', note: 'unreconciled paid' }))).toBe('OK');
    await inv();
  }, 30000);
});
