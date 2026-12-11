import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { ErrorCode } from '../../common/errors/error-codes';
import { dropScratchDb, openScratchDb, scratchSchemaOf } from '../../common/testing/scratch-db';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import {
  adminActor,
  balances,
  buildEnv,
  code,
  deferred,
  fund,
  globalViolations,
  MONEY_ENTITIES,
  MoneyEnv,
  oc,
  oraclePointsCents,
  withdraw,
} from './wallet-money.fixture';

/**
 * Area B, real races on Postgres: many real connections (second DataSource with an 8-connection pool on the same
 * schema), Promise.all, repeated. Each test builds fresh users. Whole-schema reconciliation runs after every test.
 *
 * Traceability:
 *  B-RACE-1  two withdrawals never exceed the balance          wallet-ledger.service.ts lockWallet + availCents check       'two withdrawals'
 *  B-RACE-2  no lost update (non-overdraw race)               same, pessimistic_write                                       'lost update'
 *  B-RACE-3  crossed P2P cannot deadlock                      wallet-ledger.service.ts transferP2P (ordered locks)          'crossed P2P'
 *  B-RACE-4  approve/reject of one payout: single winner      wallet-payout.service.ts approve/reject (lockPayout, M7)      'approve'
 *  B-RACE-5  process twice pays once                          wallet-payout.service.ts process (M6 claim APPROVED->PROCESSING)  'process twice'
 *  B-RACE-6  resolve idempotent / opposite outcome 409        wallet-payout.service.ts resolve                              'resolve'
 *  B-RACE-7  admin adjust vs withdraw                         wallet-adjust.service.ts + ledger lock                        'adjust vs withdraw'
 *  B-RACE-8  same commission key concurrently: credited once  commission-ledger.service.ts creditIdempotent + unique key     'creditIdempotent'
 *  B-RACE-9  flush of held commission concurrently: once      commission-ledger.service.ts flushPendingCredits               'flushPendingCredits'
 *  B-RACE-10 first credit of a brand-new wallet, in parallel  wallet-ledger.service.ts ensureWallet                          'new wallet'
 *  B-RACE-11 resolve(FAILED) while process() gateway call in flight (L1: refused 409)  wallet-payout.service.ts resolve  'GREEN'
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);
const ITER = 12;

(RUN_DB ? describe : describe.skip)('wallet money races (real PG, real concurrency)', () => {
  let base: DataSource;
  let pool: DataSource;
  let env: MoneyEnv;
  let prevHold: string | undefined;
  // the x12 race loops need more than Jest's 5 s default when coverage instrumentation is on
  jest.setTimeout(60_000);

  beforeAll(async () => {
    prevHold = process.env.COMMISSION_PAYOUT_HOLD;
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    base = await openScratchDb('t_money_race', { entities: MONEY_ENTITIES, synchronize: true });
    const schema = scratchSchemaOf(base) as string;
    pool = new DataSource({
      type: 'postgres',
      url: process.env.TEST_DB_URL,
      schema,
      entities: MONEY_ENTITIES,
      extra: { max: 8, options: `-c search_path=${schema},public` },
    });
    await pool.initialize();
    env = buildEnv(pool);
  }, 60000);
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    if (pool) await pool.destroy();
    if (base) await dropScratchDb(base);
  });
  beforeEach(() => {
    env.gateway.calls.length = 0;
    env.gateway.mode = 'ok';
    env.gateway.gate = null;
    env.gateway.entered = deferred();
  });
  afterEach(async () => {
    const pointsFor = (twd: bigint) => oraclePointsCents(twd);
    expect(await globalViolations(base, { pointsFor })).toEqual([]);
  });

  const sorted = (xs: string[]) => [...xs].sort();

  it(`two withdrawals of 70 from 100 (x${ITER}): exactly one wins, the other INSUFFICIENT, balance never negative`, async () => {
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '100.00');
      const res = await Promise.all([code(withdraw(env, u, '70.00')), code(withdraw(env, u, '70.00'))]);
      expect(sorted(res)).toEqual(sorted(['OK', ErrorCode.WALLET_INSUFFICIENT_BALANCE]));
      expect(await balances(env, u)).toEqual({ avail: '30.00', frozen: '70.00' });
      expect(await pool.getRepository(PayoutRequest).countBy({ userId: u })).toBe(1);
    }
  });

  it(`lost update (x${ITER}): two P2P of 30 from 100 both succeed -> 40 / 60 (a non-overdraw race that only the row lock protects)`, async () => {
    for (let i = 0; i < ITER; i++) {
      const [a, b] = [randomUUID(), randomUUID()];
      await fund(env, a, '100.00');
      await env.ledger.ensureWallet(b);
      const res = await Promise.all([
        code(env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '30.00' })),
        code(env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '30.00' })),
      ]);
      expect(res).toEqual(['OK', 'OK']);
      expect(await balances(env, a)).toEqual({ avail: '40.00', frozen: '0.00' });
      expect(await balances(env, b)).toEqual({ avail: '60.00', frozen: '0.00' });
    }
  });

  it(`four P2P of 30 from 100 (x${ITER}): three win, one INSUFFICIENT, sender keeps 10`, async () => {
    for (let i = 0; i < ITER; i++) {
      const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
      await fund(env, a, '100.00');
      await env.ledger.ensureWallet(b);
      await env.ledger.ensureWallet(c);
      const res = await Promise.all(
        [b, c, b, c].map((to) => code(env.ledger.transferP2P({ fromUserId: a, toUserId: to, amount: '30.00' }))),
      );
      expect(sorted(res)).toEqual(sorted(['OK', 'OK', 'OK', ErrorCode.WALLET_INSUFFICIENT_BALANCE]));
      expect((await balances(env, a)).avail).toBe('10.00');
      const total = oc((await balances(env, b)).avail) + oc((await balances(env, c)).avail);
      expect(total).toBe(9000n);
    }
  });

  it(`crossed P2P A->B and B->A in parallel (x${ITER * 2}): no deadlock, money conserved`, async () => {
    for (let i = 0; i < ITER * 2; i++) {
      const [a, b] = [randomUUID(), randomUUID()];
      await fund(env, a, '50.00');
      await fund(env, b, '50.00');
      const res = await Promise.all([
        code(env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '10.00' })),
        code(env.ledger.transferP2P({ fromUserId: b, toUserId: a, amount: '20.00' })),
        code(env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '5.00' })),
        code(env.ledger.transferP2P({ fromUserId: b, toUserId: a, amount: '1.00' })),
      ]);
      expect(res).toEqual(['OK', 'OK', 'OK', 'OK']); // a deadlock would surface as RAW:40P01
      expect(await balances(env, a)).toEqual({ avail: String((5000 - 1000 + 2000 - 500 + 100) / 100) + '.00', frozen: '0.00' });
      expect(oc((await balances(env, a)).avail) + oc((await balances(env, b)).avail)).toBe(10000n);
    }
  });

  it(`many credits in parallel (40 x 0.01) add up exactly`, async () => {
    const u = randomUUID();
    await fund(env, u, '1.00');
    const res = await Promise.all(
      Array.from({ length: 40 }, () => code(env.ledger.credit({ userId: u, amount: '0.01', reason: WalletTxReason.ADJUST, refType: 'admin_adjust', refId: randomUUID() }))),
    );
    expect(res.every((r) => r === 'OK')).toBe(true);
    expect((await balances(env, u)).avail).toBe('1.40');
  });

  const newWalletRace = async () => {
    const outcomes: string[] = [];
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      const res = await Promise.all([
        code(env.ledger.credit({ userId: u, amount: '1.00', reason: WalletTxReason.ADJUST, refType: 'admin_adjust', refId: randomUUID() })),
        code(env.ledger.credit({ userId: u, amount: '2.00', reason: WalletTxReason.ADJUST, refType: 'admin_adjust', refId: randomUUID() })),
      ]);
      outcomes.push(...res);
      // whatever happened, money must be consistent with the successes: exactly one wallet row, balance = sum of winners
      const w = await pool.query('SELECT available_balance FROM wallets WHERE user_id = $1', [u]);
      const expected = (res[0] === 'OK' ? 100n : 0n) + (res[1] === 'OK' ? 200n : 0n);
      expect(w.length).toBe(1);
      expect(oc(w[0].available_balance)).toBe(expected);
    }
    return outcomes;
  };
  it(`new wallet (x${ITER}): two parallel first credits never corrupt money (loser rolls back cleanly)`, async () => {
    const outcomes = await newWalletRace();
    for (const o of outcomes) expect(['OK', 'RAW:23505']).toContain(o);
  });
  // BUG-1 (code, robustness): ensureWallet() is find-then-insert; the loser of the race gets a raw unique violation (23505) instead of
  // crediting. Seen 12/12 runs. For a commission this loses the credit attempt of the second job (see report).
  it.failing(`BUG-1 new wallet: two parallel first credits should BOTH succeed`, async () => {
    expect((await newWalletRace()).filter((o) => o !== 'OK')).toEqual([]);
  });

  it('approve twice in parallel (x12): one approves, the other 409; approve vs reject: single winner and consistent funds', async () => {
    const admin = adminActor();
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '40.00');
      const id = await withdraw(env, u, '40.00');
      const res = await Promise.all([code(env.payouts.approve(admin, id)), code(env.payouts.approve(admin, id))]);
      expect(sorted(res)).toEqual(sorted(['OK', ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS]));
      expect((await pool.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('APPROVED');
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '40.00' });
    }
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '40.00');
      const id = await withdraw(env, u, '40.00');
      const [ap, rj] = await Promise.all([code(env.payouts.approve(admin, id)), code(env.payouts.reject(admin, id, 'no'))]);
      expect(sorted([ap, rj])).toEqual(sorted(['OK', ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS]));
      const status = (await pool.getRepository(PayoutRequest).findOneByOrFail({ id })).status;
      if (ap === 'OK') {
        expect(status).toBe('APPROVED');
        expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '40.00' });
      } else {
        expect(status).toBe('REJECTED');
        expect(await balances(env, u)).toEqual({ avail: '40.00', frozen: '0.00' });
      }
    }
  });

  it('reject twice in parallel: one release only', async () => {
    const admin = adminActor();
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '40.00');
      const id = await withdraw(env, u, '40.00');
      const res = await Promise.all([code(env.payouts.reject(admin, id, 'a')), code(env.payouts.reject(admin, id, 'b'))]);
      expect(sorted(res)).toEqual(sorted(['OK', ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS]));
      expect(await balances(env, u)).toEqual({ avail: '40.00', frozen: '0.00' });
    }
  });

  it('process twice in parallel (x12): the gateway is called exactly once, one COMPLETE move, frozen released once', async () => {
    const admin = adminActor();
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '25.00');
      const id = await withdraw(env, u, '25.00');
      await env.payouts.approve(admin, id);
      env.gateway.calls.length = 0;
      const res = await Promise.all([code(env.payouts.process(admin, id)), code(env.payouts.process(admin, id)), code(env.payouts.process(admin, id))]);
      expect(sorted(res)).toEqual(sorted(['OK', ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS, ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS]));
      expect(env.gateway.calls).toEqual([id]);
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(1);
      expect((await pool.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('COMPLETED');
    }
  });

  it('resolve: same outcome twice in parallel -> one ledger move (the replay is a no-op); opposite outcomes -> exactly one wins', async () => {
    const admin = adminActor();
    const stuck = async (u: string) => {
      await fund(env, u, '30.00');
      const id = await withdraw(env, u, '30.00');
      await env.payouts.approve(admin, id);
      env.gateway.mode = 'throw';
      await expect(env.payouts.process(admin, id)).rejects.toThrow('gateway timeout'); // stays PROCESSING
      return id;
    };
    // L1: COMPLETED twice (the only outcome allowed on a sent/unknown payout) -> one move, one replay
    for (let i = 0; i < 6; i++) {
      const u = randomUUID();
      const id = await stuck(u);
      const res = await Promise.all([
        code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'REF-1', note: 'bank yes' })),
        code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'REF-1', note: 'bank yes' })),
      ]);
      expect(res).toEqual(['OK', 'OK']);
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(1);
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_RELEASE })).toBe(0);
    }
    // L1: FAILED twice on a PROCESSING row -> both refused, nothing moves
    for (let i = 0; i < 6; i++) {
      const u = randomUUID();
      const id = await stuck(u);
      const res = await Promise.all([
        code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'bank no' })),
        code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'bank no' })),
      ]);
      expect(res).toEqual([ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL, ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL]);
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '30.00' });
      expect((await pool.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('PROCESSING');
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_RELEASE })).toBe(0);
    }
    // L1: COMPLETED vs FAILED at once: COMPLETED always wins; FAILED is the new 409 (it locked first) or INVALID_STATUS (COMPLETED committed first); never a release
    for (let i = 0; i < 6; i++) {
      const u = randomUUID();
      const id = await stuck(u);
      const [c, f] = await Promise.all([
        code(env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'REF-1', note: 'bank yes' })),
        code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'bank no' })),
      ]);
      expect(c).toBe('OK');
      expect([ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL, ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS]).toContain(f);
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_RELEASE })).toBe(0);
    }
  });

  it('adjust vs withdraw (x12): debit 80 + withdraw 50 on 100 -> exactly one; debit 30 + withdraw 50 -> both', async () => {
    const admin = adminActor();
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '100.00');
      const res = await Promise.all([code(env.adjust.adjust(admin, { userId: u, amount: '-80.00', note: 'x' })), code(withdraw(env, u, '50.00'))]);
      expect(sorted(res)).toEqual(sorted(['OK', ErrorCode.WALLET_INSUFFICIENT_BALANCE]));
      const b = await balances(env, u);
      expect(res[0] === 'OK' ? b : b).toEqual(res[0] === 'OK' ? { avail: '20.00', frozen: '0.00' } : { avail: '50.00', frozen: '50.00' });
    }
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '100.00');
      const res = await Promise.all([code(env.adjust.adjust(admin, { userId: u, amount: '-30.00' })), code(withdraw(env, u, '50.00'))]);
      expect(res).toEqual(['OK', 'OK']);
      expect(await balances(env, u)).toEqual({ avail: '20.00', frozen: '50.00' });
    }
  });

  describe('commission credit', () => {
    const input = (u: string, key: string, twd = '3200.00') => ({
      type: CommissionType.REFERRAL,
      beneficiaryUserId: u,
      beneficiaryRank: 1,
      payoutAmount: twd,
      baseAmount: '10000.00',
      ratePercent: '10',
      idempotencyKey: key,
      sourceOrderId: randomUUID(),
    });

    it('creditIdempotent: same key 6x in parallel -> one ledger row, one wallet credit (x6)', async () => {
      const losers: string[] = [];
      for (let i = 0; i < 6; i++) {
        const u = randomUUID();
        const key = `RACE-${randomUUID()}`;
        const inp = input(u, key);
        const res = await Promise.all(Array.from({ length: 6 }, () => code(env.commission.creditIdempotent(inp))));
        losers.push(...res.filter((r) => r !== 'OK'));
        expect(res.includes('OK')).toBe(true);
        expect(await pool.query('SELECT count(*)::int AS n FROM commission_ledger WHERE idempotency_key = $1', [key])).toEqual([{ n: 1 }]);
        expect(await pool.getRepository(WalletTransaction).countBy({ userId: u, reason: WalletTxReason.REFERRAL })).toBe(1);
        expect(oc((await balances(env, u)).avail)).toBe(oraclePointsCents(oc('3200.00')));
      }
      // losers (if any) must be a clean refusal (unique violation rolled back), never a partial credit
      for (const l of losers) expect(['RAW:23505', ErrorCode.COMMISSION_ALREADY_CREDITED]).toContain(l);
    });

    it('clawback in parallel (x6): the same order reversed by 4 callers at once debits the wallet once', async () => {
      for (let i = 0; i < 6; i++) {
        const u = randomUUID();
        const inp = input(u, `CBR-${randomUUID()}`);
        await env.commission.creditIdempotent(inp);
        const res = await Promise.all(Array.from({ length: 4 }, () => code(env.commission.reverseBySourceOrderIdempotent(inp.sourceOrderId as string))));
        for (const r of res) expect(['OK', 'RAW:23505']).toContain(r); // a loser may hit the reversal unique key: refused, never double-debited
        expect((await balances(env, u)).avail).toBe('0.00');
        expect(await pool.getRepository(WalletTransaction).countBy({ userId: u, direction: 'OUT' as never })).toBe(1);
      }
    });

    it('flushPendingCredits: two flushers in parallel over held rows credit each row once', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const users = Array.from({ length: 6 }, () => randomUUID());
      const keys = users.map(() => `HOLD-${randomUUID()}`);
      try {
        for (let i = 0; i < users.length; i++) await env.commission.creditIdempotent(input(users[i], keys[i]));
        for (const u of users) expect((await pool.query('SELECT 1 FROM wallets WHERE user_id = $1', [u])).length).toBe(0);
        process.env.COMMISSION_PAYOUT_HOLD = 'false';
        const [r1, r2] = await Promise.all([env.commission.flushPendingCredits({ limit: 2000 }), env.commission.flushPendingCredits({ limit: 2000 })]);
        expect(r1.flushed + r2.flushed).toBeGreaterThanOrEqual(users.length);
      } finally {
        process.env.COMMISSION_PAYOUT_HOLD = 'false';
      }
      for (const u of users) {
        expect(await pool.getRepository(WalletTransaction).countBy({ userId: u, reason: WalletTxReason.REFERRAL })).toBe(1);
        expect(oc((await balances(env, u)).avail)).toBe(oraclePointsCents(oc('3200.00')));
      }
    });
  });

  /**
   * RISK-F2 / L1 (owner decision 2026-11-23): resolve(FAILED) is refused (409 PAYOUT_SENT_TO_BANK_CANNOT_FAIL) while the payout is
   * PROCESSING (claimed by process(), possibly inside the gateway call). The bank paying afterwards must leave the points frozen->completed once.
   */
  const inFlightResolve = async (outcome: 'FAILED' | 'COMPLETED') => {
    const admin = adminActor();
    const u = randomUUID();
    await fund(env, u, '30.00');
    const id = await withdraw(env, u, '30.00');
    await env.payouts.approve(admin, id);
    env.gateway.gate = deferred();
    const proc = env.payouts.process(admin, id);
    await env.gateway.entered.promise; // process() has claimed PROCESSING and is inside the gateway (no sleep)
    let resolved: string;
    try {
      resolved = await code(env.payouts.resolve(admin, id, { outcome, gatewayRef: 'OPS-REF', note: 'operator decision during call' }));
    } finally {
      env.gateway.gate.resolve();
    }
    return { u, id, resolved, out: await proc };
  };
  it('RISK-F2/L1: resolve(FAILED) during the gateway call is refused (409), bank pays once, points end COMPLETED, nothing released', async () => {
    env.audit.error.mockClear(); // the audit spy is shared by the whole file: only THIS call may be judged (random order)
    const { u, id, resolved, out } = await inFlightResolve('FAILED');
    expect(resolved).toBe(ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL);
    expect(out.message).toBe('Payout processed');
    expect((await pool.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('COMPLETED');
    expect(env.gateway.calls).toEqual([id]);
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
    expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(1);
    expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_RELEASE })).toBe(0);
    expect(env.audit.error).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.wallet.payout.paid_after_manual_resolve' }));
  });
  it('L1: resolve(COMPLETED) during the gateway call is still allowed; the late bank success is flagged, wallet moved once', async () => {
    const { u, id, resolved, out } = await inFlightResolve('COMPLETED');
    expect(resolved).toBe('OK');
    expect(out.message).toMatch(/already been resolved manually/);
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
    expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(1);
    expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_RELEASE })).toBe(0);
  });
  it('L1: process() and resolve(FAILED) started together (x12): points are never returned; resolve is refused whichever side locks first', async () => {
    const admin = adminActor();
    for (let i = 0; i < ITER; i++) {
      const u = randomUUID();
      await fund(env, u, '30.00');
      const id = await withdraw(env, u, '30.00');
      await env.payouts.approve(admin, id);
      const [p, r] = await Promise.all([
        code(env.payouts.process(admin, id)),
        code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'racing operator' })),
      ]);
      expect(p).toBe('OK');
      expect([ErrorCode.PAYOUT_SENT_TO_BANK_CANNOT_FAIL, ErrorCode.MLM_USER_PAYOUT_INVALID_STATUS]).toContain(r);
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_RELEASE })).toBe(0);
      expect(await pool.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(1);
    }
    expect(env.gateway.calls.length).toBe(ITER);
  });
});
