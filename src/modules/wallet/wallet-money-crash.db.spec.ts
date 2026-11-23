import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import {
  adminActor,
  balances,
  closeMoneyEnv,
  code,
  fund,
  globalViolations,
  MoneyEnv,
  oc,
  openMoneyEnv,
  oraclePointsCents,
  PEG,
  USD_PER_TWD,
  withdraw,
} from './wallet-money.fixture';

/**
 * Area B, crash in the middle of a money transaction: an error is thrown AFTER the wallet row was changed and BEFORE the
 * transaction ends. Proof of full rollback (no half-way state), both by an injected application error and by a real database
 * side failure (trigger). Rule source: every money move runs inside manager.transaction (wallet-ledger.service.ts run(...),
 * wallet-payout.service.ts create/reject/process) so a throw must undo wallet + transaction + payout row together.
 *
 * Traceability:
 *  B-CRASH-1 credit/debit rolled back                     wallet-ledger.service.ts credit/debitAvailable
 *  B-CRASH-2 P2P second leg fails: first leg undone        wallet-ledger.service.ts transferP2P
 *  B-CRASH-3 payout create: no row without the freeze      wallet-payout.service.ts create
 *  B-CRASH-4 reject: status + release atomic               wallet-payout.service.ts reject
 *  B-CRASH-5 commission credit: ledger row + wallet atomic  commission-ledger.service.ts creditIdempotent
 *  B-CRASH-6 process: settlement fails after bank paid -> PAID_UNRECONCILED with frozen funds intact (designed end state)   wallet-payout.service.ts process (M6)
 *  B-CRASH-7 real DB failure (trigger) at the last insert of a money move   same
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);
(RUN_DB ? describe : describe.skip)('wallet money crash mid-transaction (real PG)', () => {
  let env: MoneyEnv;
  let prevHold: string | undefined;

  beforeAll(async () => {
    prevHold = process.env.COMMISSION_PAYOUT_HOLD;
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    env = await openMoneyEnv('t_money_crash');
  }, 60000);
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await closeMoneyEnv(env);
  });
  beforeEach(() => {
    env.gateway.calls.length = 0;
    env.gateway.mode = 'ok';
    env.gateway.gate = null;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    const pointsFor = (twd: bigint) => oraclePointsCents(twd, PEG, USD_PER_TWD);
    expect(await globalViolations(env.ds, { pointsFor })).toEqual([]);
  });

  const boom = () => new Error('boom: simulated crash');
  /** make the n-th (1-based) appendTx of the next operation throw; earlier ones run for real */
  const crashOnAppend = (n: number) => {
    const real = (env.ledger as unknown as { appendTx: (...a: unknown[]) => Promise<unknown> }).appendTx.bind(env.ledger);
    const spy = jest.spyOn(env.ledger as never, 'appendTx' as never) as unknown as jest.SpyInstance;
    for (let i = 1; i < n; i++) spy.mockImplementationOnce((...a: unknown[]) => real(...a));
    spy.mockRejectedValueOnce(boom());
    return spy;
  };
  const snapshot = async (users: string[]) => ({
    txs: await env.ds.getRepository(WalletTransaction).count(),
    payouts: await env.ds.getRepository(PayoutRequest).count(),
    bal: await Promise.all(users.map((u) => balances(env, u))),
  });

  it('credit / debit / freeze: crash after the wallet row was saved -> balance and ledger unchanged', async () => {
    const u = randomUUID();
    await fund(env, u, '100.00');
    const before = await snapshot([u]);
    crashOnAppend(1);
    expect(await code(env.ledger.credit({ userId: u, amount: '5.00', reason: WalletTxReason.ADJUST }))).toBe('RAW:Error');
    crashOnAppend(1);
    expect(await code(env.ledger.debitAvailable({ userId: u, amount: '5.00', reason: WalletTxReason.ADJUST }))).toBe('RAW:Error');
    crashOnAppend(1);
    expect(await code(env.ledger.debitAvailable({ userId: u, amount: '5.00', reason: WalletTxReason.WITHDRAW_FREEZE, freeze: true }))).toBe('RAW:Error');
    expect(await snapshot([u])).toEqual(before);
  });

  it('credit to a brand-new user: crash leaves no wallet row at all', async () => {
    const u = randomUUID();
    crashOnAppend(1);
    expect(await code(env.ledger.credit({ userId: u, amount: '5.00', reason: WalletTxReason.ADJUST }))).toBe('RAW:Error');
    expect(await env.ds.getRepository(Wallet).countBy({ userId: u })).toBe(0);
  });

  it('P2P: second leg crashes after the first leg was written -> both wallets and the pair fully rolled back', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await fund(env, a, '100.00');
    await fund(env, b, '1.00');
    const before = await snapshot([a, b]);
    crashOnAppend(2);
    expect(await code(env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '40.00' }))).toBe('RAW:Error');
    expect(await snapshot([a, b])).toEqual(before);
    // and the same transfer afterwards works exactly once
    await env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '40.00' });
    expect((await balances(env, a)).avail).toBe('60.00');
    expect((await balances(env, b)).avail).toBe('41.00');
  });

  it('payout create: crash after the freeze -> no payout row, wallet untouched; retry creates one', async () => {
    const u = randomUUID();
    await fund(env, u, '50.00');
    const before = await snapshot([u]);
    crashOnAppend(1);
    expect(await code(withdraw(env, u, '20.00'))).toBe('RAW:Error');
    expect(await snapshot([u])).toEqual(before);
    await withdraw(env, u, '20.00');
    expect(await balances(env, u)).toEqual({ avail: '30.00', frozen: '20.00' });
  });

  it('reject: crash in the release (after the status flip) -> still PENDING, funds frozen; second try releases once', async () => {
    const admin = adminActor();
    const u = randomUUID();
    await fund(env, u, '50.00');
    const id = await withdraw(env, u, '50.00');
    crashOnAppend(1);
    expect(await code(env.payouts.reject(admin, id, 'no'))).toBe('RAW:Error');
    expect((await env.ds.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('PENDING');
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '50.00' });
    await env.payouts.reject(admin, id, 'no');
    expect(await balances(env, u)).toEqual({ avail: '50.00', frozen: '0.00' });
  });

  it('commission credit: crash after the ledger row and wallet credit -> neither exists; replay with the same key credits once', async () => {
    const u = randomUUID();
    const key = `CRASH-${randomUUID()}`;
    const input = {
      type: CommissionType.REFERRAL,
      beneficiaryUserId: u,
      beneficiaryRank: 1,
      payoutAmount: '3200.00',
      baseAmount: '10000.00',
      ratePercent: '10',
      idempotencyKey: key,
      sourceOrderId: randomUUID(),
    };
    crashOnAppend(1);
    expect(await code(env.commission.creditIdempotent(input))).toBe('RAW:Error');
    expect(await env.ds.query('SELECT count(*)::int AS n FROM commission_ledger WHERE idempotency_key = $1', [key])).toEqual([{ n: 0 }]);
    expect(await env.ds.getRepository(Wallet).countBy({ userId: u })).toBe(0);
    await env.commission.creditIdempotent(input);
    await env.commission.creditIdempotent(input);
    expect(await env.ds.getRepository(WalletTransaction).countBy({ userId: u })).toBe(1);
    expect(oc((await balances(env, u)).avail)).toBe(oraclePointsCents(oc('3200.00'), PEG, USD_PER_TWD));
  });

  it('process: wallet settlement crashes AFTER the bank paid -> PAID_UNRECONCILED, gateway ref kept, frozen funds intact, nothing re-sendable; ops resolve closes it once', async () => {
    const admin = adminActor();
    const u = randomUUID();
    await fund(env, u, '40.00');
    const id = await withdraw(env, u, '40.00');
    await env.payouts.approve(admin, id);
    jest.spyOn(env.ledger, 'completeFrozen').mockRejectedValueOnce(boom());
    const out = await env.payouts.process(admin, id);
    expect(out.message).toMatch(/PAID_UNRECONCILED/);
    const row = await env.ds.getRepository(PayoutRequest).findOneByOrFail({ id });
    expect(row.status).toBe('PAID_UNRECONCILED');
    expect(row.gatewayRef).toBe(`REF-${id.slice(0, 8)}`);
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '40.00' });
    expect(await env.ds.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(0);
    // a second process must not reach the bank again
    expect(await code(env.payouts.process(admin, id))).toBe('MLM_USER_PAYOUT_INVALID_STATUS');
    expect(env.gateway.calls).toEqual([id]);
    // FAILED is refused for a paid payout (it would hand the points back after the bank paid)
    expect(await code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'try to release' }))).toBe('PAYOUT_PAID_CANNOT_FAIL');
    await env.payouts.resolve(admin, id, { outcome: 'COMPLETED', note: 'bank confirmed' });
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
  });

  describe('L1 (RISK-F2): resolve(FAILED) is refused once the order may be at the bank', () => {
    const count = (id: string, reason: WalletTxReason) => env.ds.getRepository(WalletTransaction).countBy({ refId: id, reason });
    const status = async (id: string) => (await env.ds.getRepository(PayoutRequest).findOneByOrFail({ id })).status;
    const stuckProcessing = async (u: string, amount = '30.00') => {
      const admin = adminActor();
      await fund(env, u, amount);
      const id = await withdraw(env, u, amount);
      await env.payouts.approve(admin, id);
      env.gateway.mode = 'throw';
      await expect(env.payouts.process(admin, id)).rejects.toThrow('gateway timeout'); // outcome unknown, row stays PROCESSING
      return id;
    };

    it('PROCESSING (gateway outcome unknown): FAILED is refused with the new 409, wallet and ledger unchanged, then COMPLETED works once and replays', async () => {
      const admin = adminActor();
      const u = randomUUID();
      const id = await stuckProcessing(u);
      const txBefore = await env.ds.getRepository(WalletTransaction).countBy({ userId: u });
      for (let i = 0; i < 2; i++) {
        expect(await code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'maybe not sent' }))).toBe('PAYOUT_SENT_TO_BANK_CANNOT_FAIL');
      }
      expect(await status(id)).toBe('PROCESSING');
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '30.00' });
      expect(await env.ds.getRepository(WalletTransaction).countBy({ userId: u })).toBe(txBefore);
      expect(await count(id, WalletTxReason.WITHDRAW_RELEASE)).toBe(0);
      // after reconciling with the bank: it paid -> COMPLETED with the bank reference (idempotent)
      await env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'BANK-9', note: 'bank statement BANK-9' });
      await env.payouts.resolve(admin, id, { outcome: 'COMPLETED', gatewayRef: 'BANK-9', note: 'replay' });
      expect(await status(id)).toBe('COMPLETED');
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '0.00' });
      expect(await count(id, WalletTxReason.WITHDRAW_COMPLETE)).toBe(1);
      // FAILED after COMPLETED is the old invalid-status refusal, still no release
      expect(await code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'too late' }))).toBe('MLM_USER_PAYOUT_INVALID_STATUS');
      expect(await count(id, WalletTxReason.WITHDRAW_RELEASE)).toBe(0);
    });

    it('PROCESSING row that already has a gateway reference keeps the older PAYOUT_PAID_CANNOT_FAIL code', async () => {
      const admin = adminActor();
      const id = await stuckProcessing(randomUUID());
      await env.ds.query('UPDATE payout_requests SET gateway_ref = $1 WHERE id = $2', ['REF-SET', id]); // SQL: row carries a ref, as after a partial write
      expect(await code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'ref present' }))).toBe('PAYOUT_PAID_CANNOT_FAIL');
    });

    it('APPROVED (never sent): resolve is not applicable (unchanged INVALID_STATUS, nothing moves); the legitimate unsent exits still release exactly once', async () => {
      const admin = adminActor();
      const u = randomUUID();
      await fund(env, u, '30.00');
      const id = await withdraw(env, u, '30.00');
      await env.payouts.approve(admin, id);
      expect(await code(env.payouts.resolve(admin, id, { outcome: 'FAILED', note: 'not sent yet' }))).toBe('MLM_USER_PAYOUT_INVALID_STATUS');
      expect(await status(id)).toBe('APPROVED');
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '30.00' });
      expect(env.gateway.calls).toEqual([]);
      // gateway answers a definite failure -> PAY_FAILED, points back once
      env.gateway.mode = 'fail';
      await env.payouts.process(admin, id);
      expect(await status(id)).toBe('PAY_FAILED');
      expect(await balances(env, u)).toEqual({ avail: '30.00', frozen: '0.00' });
      expect(await count(id, WalletTxReason.WITHDRAW_RELEASE)).toBe(1);
      expect(await count(id, WalletTxReason.WITHDRAW_COMPLETE)).toBe(0);
    });

    it('PENDING (never sent): reject still releases the points exactly once', async () => {
      const admin = adminActor();
      const u = randomUUID();
      await fund(env, u, '30.00');
      const id = await withdraw(env, u, '30.00');
      await env.payouts.reject(admin, id, 'not eligible');
      expect(await status(id)).toBe('REJECTED');
      expect(await balances(env, u)).toEqual({ avail: '30.00', frozen: '0.00' });
      expect(await count(id, WalletTxReason.WITHDRAW_RELEASE)).toBe(1);
    });
  });

  it('process: gateway reports failure, the release crashes -> stays PROCESSING with frozen intact (no half release)', async () => {
    const admin = adminActor();
    const u = randomUUID();
    await fund(env, u, '40.00');
    const id = await withdraw(env, u, '40.00');
    await env.payouts.approve(admin, id);
    env.gateway.mode = 'fail';
    jest.spyOn(env.ledger, 'releaseFrozen').mockRejectedValueOnce(boom());
    await expect(env.payouts.process(admin, id)).rejects.toThrow('boom');
    expect((await env.ds.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('PROCESSING');
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '40.00' });
  });

  describe('real database failure (trigger raises on the last insert of a money move)', () => {
    const install = async (cond: string) => {
      await env.ds.query(`CREATE OR REPLACE FUNCTION money_crash_guard() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'simulated database failure' USING ERRCODE = 'P0001'; END $$ LANGUAGE plpgsql`);
      await env.ds.query(`CREATE TRIGGER money_crash_trg BEFORE INSERT ON wallet_transactions FOR EACH ROW WHEN (${cond}) EXECUTE FUNCTION money_crash_guard()`);
    };
    const uninstall = () => env.ds.query('DROP TRIGGER IF EXISTS money_crash_trg ON wallet_transactions');

    it('P2P: the IN leg insert fails in the database -> OUT leg and both balances rolled back', async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      await fund(env, a, '100.00');
      await fund(env, b, '1.00');
      const before = await snapshot([a, b]);
      await install(`NEW.direction = 'IN' AND NEW.reason = 'P2P'`);
      try {
        expect(await code(env.ledger.transferP2P({ fromUserId: a, toUserId: b, amount: '13.13' }))).toBe('RAW:P0001');
      } finally {
        await uninstall();
      }
      expect(await snapshot([a, b])).toEqual(before);
    });

    it('process: the WITHDRAW_COMPLETE insert fails in the database -> PAID_UNRECONCILED, frozen intact, no COMPLETE row', async () => {
      const admin = adminActor();
      const u = randomUUID();
      await fund(env, u, '13.13');
      const id = await withdraw(env, u, '13.13');
      await env.payouts.approve(admin, id);
      await install(`NEW.reason = 'WITHDRAW_COMPLETE'`);
      try {
        const out = await env.payouts.process(admin, id);
        expect(out.message).toMatch(/PAID_UNRECONCILED/);
      } finally {
        await uninstall();
      }
      expect((await env.ds.getRepository(PayoutRequest).findOneByOrFail({ id })).status).toBe('PAID_UNRECONCILED');
      expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '13.13' });
      expect(await env.ds.getRepository(WalletTransaction).countBy({ refId: id, reason: WalletTxReason.WITHDRAW_COMPLETE })).toBe(0);
    });

    it('payout create: the freeze insert fails in the database -> no payout row, wallet untouched', async () => {
      const u = randomUUID();
      await fund(env, u, '13.13');
      const before = await snapshot([u]);
      await install(`NEW.reason = 'WITHDRAW_FREEZE'`);
      try {
        expect(await code(withdraw(env, u, '13.13'))).toBe('RAW:P0001');
      } finally {
        await uninstall();
      }
      expect(await snapshot([u])).toEqual(before);
    });
  });
});
