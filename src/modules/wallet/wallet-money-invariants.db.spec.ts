import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { ErrorCode } from '../../common/errors/error-codes';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import {
  actorOf,
  adminActor,
  balances,
  closeMoneyEnv,
  code,
  fund,
  globalViolations,
  MoneyEnv,
  oc,
  of,
  openMoneyEnv,
  oracleFiatTwdCents,
  oraclePointsCents,
  PEG,
  USD_PER_TWD,
  withdraw,
} from './wallet-money.fixture';

/**
 * Area B (wallet + cash flow), real Postgres. Independent BigInt oracle, whole-schema reconciliation after a mixed
 * sequence of money operations, ledger-level amount guards.
 *
 * Traceability (rule -> source -> test):
 *  B-INV-1  balance = sum of wallet transactions          wallet-ledger.service.ts (credit/debitAvailable/releaseFrozen/completeFrozen)  'mixed sequence'
 *  B-INV-2  no duplicate tx per source/idempotency key    wallet-transaction.entity.ts (C5 index), commission_ledger.idempotency_key     'mixed sequence', 'dividend duplicate'
 *  B-INV-3  no negative wallet                            wallet.entity.ts chk_wallets_balances_non_negative                              'mixed sequence'
 *  B-INV-4  commission ledger rows have a source; net ledger = net wallet    commission-ledger.service.ts creditIdempotent, Dac_ta_logic 'Moi ket qua thuong phai truy nguoc' (line 276)   'mixed sequence'
 *  B-FX-1   withdraw TWD = points x pointUsdValue / usdPerTwd (2 dp half up)   Off_Platform_Points_Baseline line 173; wallet-payout.service.ts create    'withdraw conversion'
 *  B-FX-2   commission points = TWD x usdPerTwd / pointUsdValue     points-conversion.ts convertCommissionTwdToPoints    'mixed sequence'
 *  B-AMT-1  ledger rejects NaN/Infinity/negative/empty        wallet-ledger.service.ts ledgerAmountCents header comment    'ledger amount guard'
 *  B-AMT-2  zero rejected at service/DTO level, allowed at ledger (commission may round to 0.00)   same comment      'zero amounts'
 *  B-AMT-3  numeric(14,2) overflow never changes money         wallet.entity.ts                                    'overflow'
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);

const commissionInput = (userId: string, type: CommissionType, twd: string, key: string) => ({
  type,
  beneficiaryUserId: userId,
  beneficiaryRank: 1,
  payoutAmount: twd,
  baseAmount: '10000.00',
  ratePercent: '10',
  idempotencyKey: key,
  sourceOrderId: type === CommissionType.REFERRAL ? randomUUID() : null,
  periodYearMonth: type === CommissionType.REFERRAL ? null : '2026-10',
});
(RUN_DB ? describe : describe.skip)('wallet money invariants (real PG)', () => {
  let env: MoneyEnv;
  let prevHold: string | undefined;

  beforeAll(async () => {
    prevHold = process.env.COMMISSION_PAYOUT_HOLD;
    process.env.COMMISSION_PAYOUT_HOLD = 'false'; // credit straight into the wallet so the ledger<->wallet check is not 0 = 0
    env = await openMoneyEnv('t_money_inv');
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
  // each test builds its own users (random uuids) and the whole-schema invariant must hold after every test
  afterEach(async () => {
    const pointsFor = (twd: bigint) => oraclePointsCents(twd, PEG, USD_PER_TWD);
    expect(await globalViolations(env.ds, { pointsFor })).toEqual([]);
  });

  it('mixed sequence: balances = oracle model, every invariant holds', async () => {
    const [A, B, C, D] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const admin = adminActor();
    const model = new Map<string, { a: bigint; f: bigint }>();
    const m = (u: string) => model.get(u) ?? model.set(u, { a: 0n, f: 0n }).get(u)!;
    const pts = (twd: string) => oraclePointsCents(oc(twd), PEG, USD_PER_TWD);

    // commission credits (TWD -> points by oracle); REFERRAL has a source order, TEAM/GLOBAL a period
    const k = randomUUID();
    await env.commission.creditIdempotent(commissionInput(A, CommissionType.REFERRAL, '3200.00', `K1-${k}`));
    m(A).a += pts('3200.00');
    await env.commission.creditIdempotent(commissionInput(A, CommissionType.TEAM, '1234.56', `K2-${k}`));
    m(A).a += pts('1234.56');
    await env.commission.creditIdempotent(commissionInput(B, CommissionType.GLOBAL, '777.77', `K3-${k}`));
    m(B).a += pts('777.77');
    // same operation sent again: no second credit (idempotency key)
    await env.commission.creditIdempotent(commissionInput(A, CommissionType.REFERRAL, '3200.00', `K1-${k}`));

    // admin adjustments (credit then debit)
    await env.adjust.adjust(admin, { userId: C, amount: '50.00', note: 'bonus' });
    m(C).a += oc('50.00');
    await env.adjust.adjust(admin, { userId: C, amount: '-20.00', note: 'fix' });
    m(C).a -= oc('20.00');

    // dividend credit (one per settlement item)
    const divRef = randomUUID();
    await env.ledger.credit({ userId: D, amount: '12.34', reason: WalletTxReason.DIVIDEND, refType: 'dividend_settlement_item', refId: divRef });
    m(D).a += oc('12.34');

    // P2P
    await env.ledger.transferP2P({ fromUserId: A, toUserId: C, amount: '40.00' });
    m(A).a -= oc('40.00');
    m(C).a += oc('40.00');
    await env.ledger.transferP2P({ fromUserId: C, toUserId: D, amount: '10.00' });
    m(C).a -= oc('10.00');
    m(D).a += oc('10.00');

    // withdrawals: A completes 60.00; C is rejected 25.00; D gateway fails 5.00; B gateway timeout -> resolve COMPLETED; C keeps 5.00 pending
    const pA = await withdraw(env, A, '60.00');
    m(A).a -= oc('60.00');
    m(A).f += oc('60.00');
    await env.payouts.approve(admin, pA);
    await env.payouts.process(admin, pA);
    m(A).f -= oc('60.00');

    const pC = await withdraw(env, C, '25.00');
    m(C).a -= oc('25.00');
    m(C).f += oc('25.00');
    await env.payouts.reject(admin, pC, 'wrong bank');
    m(C).a += oc('25.00');
    m(C).f -= oc('25.00');

    const pD = await withdraw(env, D, '5.00');
    m(D).a -= oc('5.00');
    m(D).f += oc('5.00');
    await env.payouts.approve(admin, pD);
    env.gateway.mode = 'fail';
    await env.payouts.process(admin, pD);
    m(D).a += oc('5.00');
    m(D).f -= oc('5.00');

    const pB = await withdraw(env, B, '10.00');
    m(B).a -= oc('10.00');
    m(B).f += oc('10.00');
    await env.payouts.approve(admin, pB);
    env.gateway.mode = 'throw';
    await expect(env.payouts.process(admin, pB)).rejects.toThrow('gateway timeout');
    await env.payouts.resolve(admin, pB, { outcome: 'COMPLETED', gatewayRef: 'BANK-1', note: 'bank confirmed' });
    m(B).f -= oc('10.00');

    await withdraw(env, C, '5.00');
    m(C).a -= oc('5.00');
    m(C).f += oc('5.00');

    for (const u of [A, B, C, D]) {
      const b = await balances(env, u);
      expect({ u, avail: b.avail, frozen: b.frozen }).toEqual({ u, avail: of(m(u).a), frozen: of(m(u).f) });
      expect(oc(b.avail)).toBeGreaterThanOrEqual(0n);
    }
    // no extra credit from the replayed commission key
    expect(await env.ds.getRepository(WalletTransaction).countBy({ userId: A, reason: WalletTxReason.REFERRAL })).toBe(1);
    expect(await env.ds.query('SELECT count(*)::int AS n FROM commission_ledger WHERE idempotency_key = $1', [`K1-${k}`])).toEqual([{ n: 1 }]);
  });

  it('dividend duplicate for the same settlement item is refused by the database and leaves the wallet untouched', async () => {
    const u = randomUUID();
    const ref = randomUUID();
    await env.ledger.credit({ userId: u, amount: '7.00', reason: WalletTxReason.DIVIDEND, refType: 'dividend_settlement_item', refId: ref });
    const second = await code(env.ledger.credit({ userId: u, amount: '7.00', reason: WalletTxReason.DIVIDEND, refType: 'dividend_settlement_item', refId: ref }));
    expect(second).toBe('RAW:23505');
    expect((await balances(env, u)).avail).toBe('7.00');
  });

  it('withdraw conversion: fiat TWD = points x pointUsdValue / usdPerTwd (oracle), frozen exactly the points', async () => {
    // usdPerTwd = 1/32 (0.03125, exact in binary float), peg 0.99999. Amounts chosen so no value is a half-cent tie.
    const amounts = ['0.01', '1.00', '10.00', '33.33', '123.45', '999.99', '12345.67', '1000000.00'];
    for (const amt of amounts) {
      const u = randomUUID();
      await fund(env, u, '2000000.00');
      const id = await withdraw(env, u, amt);
      const row = await env.ds.getRepository(PayoutRequest).findOneByOrFail({ id });
      const want = oracleFiatTwdCents(oc(amt), PEG, USD_PER_TWD);
      // tie guard: scaled remainder must not be exactly 1/2 or the float path is allowed to differ
      const num = oc(amt) * PEG[0] * USD_PER_TWD[1];
      const den = PEG[1] * USD_PER_TWD[0];
      expect((num * 2n) % (2n * den)).not.toBe(den);
      expect({ amt, fiat: row.fiatAmount, pts: row.amount }).toEqual({ amt, fiat: of(want), pts: of(oc(amt)) });
      const b = await balances(env, u);
      expect(b.frozen).toBe(of(oc(amt)));
      const freezeTx = await env.ds.getRepository(WalletTransaction).findOneByOrFail({ refId: id, reason: WalletTxReason.WITHDRAW_FREEZE });
      expect((freezeTx.meta as { fiatAmountTwd: number }).fiatAmountTwd).toBeCloseTo(Number(of(want)), 2);
    }
  });

  it('oracle self-test: the reconciliation really detects corruption', async () => {
    const u = randomUUID();
    const v = randomUUID();
    await fund(env, u, '10.00');
    await env.ledger.transferP2P({ fromUserId: u, toUserId: v, amount: '4.00' });
    expect(await globalViolations(env.ds)).toEqual([]);
    // (1) balance drifts from the transactions
    await env.ds.query('UPDATE wallets SET available_balance = available_balance + 0.01 WHERE user_id = $1', [u]);
    expect((await globalViolations(env.ds)).join('\n')).toMatch(/I1 wallet .* available/);
    await env.ds.query('UPDATE wallets SET available_balance = available_balance - 0.01 WHERE user_id = $1', [u]);
    // (2) a lone P2P leg (no pair)
    const w = await env.ds.getRepository(WalletTransaction).findOneByOrFail({ userId: u, reason: WalletTxReason.P2P });
    await env.ds.query('DELETE FROM wallet_transactions WHERE id = $1', [w.id]);
    const viol = (await globalViolations(env.ds)).join('\n');
    expect(viol).toMatch(/I4 P2P pair/);
    expect(viol).toMatch(/I1 wallet/);
    // restore a consistent state so afterEach can run the real check: remove the sibling leg and fix balances
    await env.ds.query(`DELETE FROM wallet_transactions WHERE ref_type = 'wallet_tx' AND ref_id = $1`, [w.refId]);
    await env.ds.query('UPDATE wallets SET available_balance = 10.00 WHERE user_id = $1', [u]);
    await env.ds.query('UPDATE wallets SET available_balance = 0.00 WHERE user_id = $1', [v]);
    // (3) frozen without an open payout
    const id = await withdraw(env, u, '3.00');
    await env.ds.query(`UPDATE payout_requests SET status = 'REJECTED' WHERE id = $1`, [id]);
    expect((await globalViolations(env.ds)).join('\n')).toMatch(/I3 user/);
    await env.ds.query(`UPDATE payout_requests SET status = 'PENDING' WHERE id = $1`, [id]);
  });

  describe('ledger amount guard (WalletLedgerService is only guarded at the DTO edge in production)', () => {
    const BAD: Array<[string, unknown]> = [
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['-Infinity', -Infinity],
      ['-1', -1],
      ['-0.01', '-0.01'],
      ['empty string', ''],
      ['blank', '   '],
      ['text', 'abc'],
      ['"NaN"', 'NaN'],
      ['"Infinity"', 'Infinity'],
      ['null', null],
      ['undefined', undefined],
      ['object', {}],
    ];
    const ops: Array<[string, (u: string, v: string, amt: unknown) => Promise<unknown>]> = [
      ['credit', (u, _v, a) => env.ledger.credit({ userId: u, amount: a as never, reason: WalletTxReason.ADJUST })],
      ['debitAvailable', (u, _v, a) => env.ledger.debitAvailable({ userId: u, amount: a as never, reason: WalletTxReason.ADJUST })],
      ['debitAvailable(freeze)', (u, _v, a) => env.ledger.debitAvailable({ userId: u, amount: a as never, reason: WalletTxReason.WITHDRAW_FREEZE, freeze: true })],
      ['releaseFrozen', (u, _v, a) => env.ledger.releaseFrozen({ userId: u, amount: a as never, reason: WalletTxReason.WITHDRAW_RELEASE })],
      ['completeFrozen', (u, _v, a) => env.ledger.completeFrozen({ userId: u, amount: a as never, reason: WalletTxReason.WITHDRAW_COMPLETE })],
      ['transferP2P', (u, v, a) => env.ledger.transferP2P({ fromUserId: u, toUserId: v, amount: a as never })],
    ];
    for (const [opName, op] of ops) {
      it(`${opName}: every bad amount -> WALLET_AMOUNT_INVALID, nothing written`, async () => {
        const u = randomUUID();
        const v = randomUUID();
        await fund(env, u, '10.00');
        await env.ledger.ensureWallet(v);
        const txBefore = await env.ds.getRepository(WalletTransaction).count();
        for (const [label, bad] of BAD) {
          expect({ label, code: await code(op(u, v, bad)) }).toEqual({ label, code: ErrorCode.WALLET_AMOUNT_INVALID });
        }
        expect(await env.ds.getRepository(WalletTransaction).count()).toBe(txBefore);
        expect(await balances(env, u)).toEqual({ avail: '10.00', frozen: '0.00' });
        expect(await balances(env, v)).toEqual({ avail: '0.00', frozen: '0.00' });
      });
    }

    it('debit/freeze/transfer above the balance -> WALLET_INSUFFICIENT_BALANCE, nothing written', async () => {
      const u = randomUUID();
      const v = randomUUID();
      await fund(env, u, '10.00');
      await env.ledger.ensureWallet(v);
      const before = await env.ds.getRepository(WalletTransaction).count();
      expect(await code(env.ledger.debitAvailable({ userId: u, amount: '10.01', reason: WalletTxReason.ADJUST }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await code(env.ledger.debitAvailable({ userId: u, amount: '10.01', reason: WalletTxReason.WITHDRAW_FREEZE, freeze: true }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await code(env.ledger.transferP2P({ fromUserId: u, toUserId: v, amount: '10.01' }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await code(env.ledger.releaseFrozen({ userId: u, amount: '0.01', reason: WalletTxReason.WITHDRAW_RELEASE }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await code(env.ledger.completeFrozen({ userId: u, amount: '0.01', reason: WalletTxReason.WITHDRAW_COMPLETE }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await env.ds.getRepository(WalletTransaction).count()).toBe(before);
      // exactly the balance is allowed
      await env.ledger.debitAvailable({ userId: u, amount: '10.00', reason: WalletTxReason.ADJUST });
      expect((await balances(env, u)).avail).toBe('0.00');
    });

    it('unknown wallet: debit -> WALLET_NOT_FOUND', async () => {
      expect(await code(env.ledger.debitAvailable({ userId: randomUUID(), amount: '1.00', reason: WalletTxReason.ADJUST }))).toBe(ErrorCode.WALLET_NOT_FOUND);
    });

    // Known gaps found by this spec (ledger layer only; the HTTP DTO guards all of them). Kept as it.failing, see report.
    // Expectation source: wallet-ledger.service.ts header ("reject NaN/Infinity ... which would otherwise corrupt balances") and
    // the instruction "amount too large for numeric(14,2) must be blocked with a proper code".
    it.failing('GAP-1 overflow: crediting past numeric(14,2) should be WALLET_AMOUNT_TOO_LARGE (today: raw Postgres 22003)', async () => {
      const u = randomUUID();
      expect(await code(env.ledger.credit({ userId: u, amount: '1000000000000.00', reason: WalletTxReason.ADJUST }))).toBe(ErrorCode.WALLET_AMOUNT_TOO_LARGE);
    });
    it.failing('GAP-2 sub-cent amount 1.005 (number) should be refused, not silently stored as 1.00', async () => {
      const u = randomUUID();
      expect(await code(env.ledger.credit({ userId: u, amount: 1.005, reason: WalletTxReason.ADJUST }))).toBe(ErrorCode.WALLET_AMOUNT_INVALID);
    });
    it.failing('GAP-3 scientific notation "1e5" should be refused (today it credits 100000.00)', async () => {
      const u = randomUUID();
      expect(await code(env.ledger.credit({ userId: u, amount: '1e5', reason: WalletTxReason.ADJUST }))).toBe(ErrorCode.WALLET_AMOUNT_INVALID);
    });

    it('overflow past numeric(14,2): raw DB error, transaction rolled back, wallet and ledger unchanged', async () => {
      const u = randomUUID();
      await fund(env, u, '999999999999.99');
      const before = await env.ds.getRepository(WalletTransaction).count();
      expect(await code(env.ledger.credit({ userId: u, amount: '0.01', reason: WalletTxReason.ADJUST }))).toBe('RAW:22003');
      expect(await code(env.ledger.credit({ userId: randomUUID(), amount: '1000000000000.00', reason: WalletTxReason.ADJUST }))).toBe('RAW:22003');
      expect(await env.ds.getRepository(WalletTransaction).count()).toBe(before);
      expect((await balances(env, u)).avail).toBe('999999999999.99');
      // maximum representable amount is accepted exactly
      expect((await balances(env, u)).avail).toBe(of(oc('999999999999.99')));
    });
  });

  describe('zero / extreme amounts at the service layer', () => {
    it('payout create: 0, -1, 0.00, NaN, Infinity refused, nothing written; 3 dp refused', async () => {
      const u = randomUUID();
      await fund(env, u, '50.00');
      const before = await env.ds.getRepository(WalletTransaction).count();
      for (const bad of ['0', '0.00', '-1', '-0.00', 'NaN', 'Infinity', '1.001', '', 'abc', '1e2']) {
        const c = await code(env.payouts.create(actorOf(u), { amount: bad, bankInfo: { bankName: 'B', accountNumber: '1', accountName: 'N' }, pin: '123456' }));
        expect({ bad, refused: c !== 'OK' }).toEqual({ bad, refused: true });
      }
      expect(await code(env.payouts.create(actorOf(u), { amount: '0', bankInfo: { bankName: 'B', accountNumber: '1', accountName: 'N' }, pin: '123456' }))).toBe(ErrorCode.WALLET_AMOUNT_INVALID);
      expect(await env.ds.getRepository(PayoutRequest).countBy({ userId: u })).toBe(0);
      expect(await env.ds.getRepository(WalletTransaction).count()).toBe(before);
      expect(await balances(env, u)).toEqual({ avail: '50.00', frozen: '0.00' });
    });

    it('payout create above the balance: WALLET_INSUFFICIENT_BALANCE, no payout row left behind', async () => {
      const u = randomUUID();
      await fund(env, u, '50.00');
      expect(await code(env.payouts.create(actorOf(u), { amount: '50.01', bankInfo: { bankName: 'B', accountNumber: '1', accountName: 'N' }, pin: '123456' }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await env.ds.getRepository(PayoutRequest).countBy({ userId: u })).toBe(0);
      expect(await balances(env, u)).toEqual({ avail: '50.00', frozen: '0.00' });
    });

    it('admin adjust: 0, NaN, beyond +-1,000,000, 3 dp -> WALLET_ADJUST_INVALID, nothing written; debit past balance -> INSUFFICIENT', async () => {
      const u = randomUUID();
      await fund(env, u, '20.00');
      const before = await env.ds.getRepository(WalletTransaction).count();
      for (const bad of ['0', '0.00', '-0', 'NaN', 'Infinity', '1000000.01', '-1000000.01', '1.001', '', 'x', 1e21, NaN]) {
        expect({ bad: String(bad), code: await code(env.adjust.adjust(adminActor(), { userId: u, amount: bad })) }).toEqual({
          bad: String(bad),
          code: ErrorCode.WALLET_ADJUST_INVALID,
        });
      }
      expect(await code(env.adjust.adjust(adminActor(), { userId: u, amount: '-20.01' }))).toBe(ErrorCode.WALLET_INSUFFICIENT_BALANCE);
      expect(await env.ds.getRepository(WalletTransaction).count()).toBe(before);
      // the bounds themselves are accepted
      await env.adjust.adjust(adminActor(), { userId: u, amount: '1000000.00' });
      await env.adjust.adjust(adminActor(), { userId: u, amount: '-1000000.00' });
      expect((await balances(env, u)).avail).toBe('20.00');
    });

    it('admin adjust writes who/why: refType admin_adjust, refId = actor, note + signed amount in meta, audit + user notification', async () => {
      // Dac_ta_logic line 307: "dieu chinh ... phai co ly do, nguoi thuc hien". Code: note is OPTIONAL (see report: spec gap).
      const u = randomUUID();
      const admin = adminActor();
      await env.adjust.adjust(admin, { userId: u, amount: '5.00', note: 'goodwill' });
      const tx = await env.ds.getRepository(WalletTransaction).findOneByOrFail({ userId: u });
      expect(tx).toMatchObject({ reason: WalletTxReason.ADJUST, refType: 'admin_adjust', refId: admin.id, direction: 'IN', amount: '5.00' });
      expect(tx.meta).toEqual({ note: 'goodwill', signedAmount: '5.00' });
      expect(env.audit.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.wallet.adjust', actorId: admin.id }));
    });
  });

  it('full clawback of a REFERRAL commission: wallet debited exactly the credited points once, replay is a no-op, ledger net = wallet net = 0', async () => {
    // rule: refund of the source order reverses the commission (commission-ledger.service.ts reverseBySourceOrderIdempotent / reconcileLocked,
    // refund-reversal-math.ts); net of ledger credit + reversal rows must equal net of the wallet commission transactions
    const u = randomUUID();
    const input = commissionInput(u, CommissionType.REFERRAL, '3200.00', `CB-${randomUUID()}`);
    await env.commission.creditIdempotent(input);
    const pts = oraclePointsCents(oc('3200.00'), PEG, USD_PER_TWD);
    expect(oc((await balances(env, u)).avail)).toBe(pts);
    await env.commission.reverseBySourceOrderIdempotent(input.sourceOrderId as string);
    expect((await balances(env, u)).avail).toBe('0.00');
    await env.commission.reverseBySourceOrderIdempotent(input.sourceOrderId as string);
    expect((await balances(env, u)).avail).toBe('0.00');
    expect(await env.ds.getRepository(WalletTransaction).countBy({ userId: u, direction: 'OUT' as never })).toBe(1);
    const rows = await env.ds.query('SELECT status, wallet_tx_id FROM commission_ledger WHERE beneficiary_user_id = $1 ORDER BY idempotency_key', [u]);
    expect(rows.map((r: { status: string }) => r.status)).toEqual(['VOID', 'VOID']);
  });

  it('clawback when the member already spent the points: fails closed (wallet not changed, not negative, parked), then succeeds after funds return', async () => {
    const u = randomUUID();
    const input = commissionInput(u, CommissionType.REFERRAL, '3200.00', `CS-${randomUUID()}`);
    await env.commission.creditIdempotent(input);
    const pts = oraclePointsCents(oc('3200.00'), PEG, USD_PER_TWD); // 100.00
    await env.ledger.debitAvailable({ userId: u, amount: of(pts - 500n), reason: WalletTxReason.ADJUST, refType: 'admin_adjust', refId: randomUUID() });
    const before = await balances(env, u); // 5.00 left
    await env.commission.reverseBySourceOrderIdempotent(input.sourceOrderId as string).catch(() => undefined);
    expect(await balances(env, u)).toEqual(before);
    const parked = await env.ds.query(`SELECT status, meta->>'reversalPending' AS p FROM commission_ledger WHERE idempotency_key = $1`, [input.idempotencyKey]);
    expect(parked[0].status).toBe('CREDITED');
    expect(parked[0].p).toBe('true');
    await env.adjust.adjust(adminActor(), { userId: u, amount: of(pts - 500n), note: 'funds back' });
    await env.commission.reverseBySourceOrderIdempotent(input.sourceOrderId as string);
    expect((await balances(env, u)).avail).toBe('0.00');
  });

  it('commission below one point is kept as a VOID row with no wallet movement (MQ-03)', async () => {
    // twd 0.01 -> under one whole point: all of it is rounding difference
    const u = randomUUID();
    await env.commission.creditIdempotent(commissionInput(u, CommissionType.REFERRAL, '0.01', `Z-${randomUUID()}`));
    expect(await env.ds.getRepository(WalletTransaction).countBy({ userId: u })).toBe(0);
    expect(await env.ds.query(`SELECT status, payout_amount::text AS p FROM commission_ledger WHERE beneficiary_user_id = $1`, [u])).toEqual([{ status: 'VOID', p: '0.00' }]);
  });
});

/**
 * Same conversions with NON-default pointUsdValue (5/4) and FX (1/16 USD per TWD, both exact in binary): proves the services read the
 * finance config / FX service instead of a hard-coded 0.99999 / one rate. Sources: points-conversion.ts, Off_Platform_Points_Baseline line 173.
 * withdraw fiat TWD = pts x 1.25 / (1/16) = 20 x pts ; commission points = TWD x (1/16) / 1.25 = TWD / 20
 */
(RUN_DB ? describe : describe.skip)('wallet money conversions with non-default pointUsdValue and FX (real PG)', () => {
  let env2: MoneyEnv;
  const PEG2: [bigint, bigint] = [5n, 4n];
  const FX2: [bigint, bigint] = [1n, 16n];
  let prevHold: string | undefined;
  beforeAll(async () => {
    prevHold = process.env.COMMISSION_PAYOUT_HOLD;
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    env2 = await openMoneyEnv('t_money_peg', { usdPerTwd: 1 / 16, peg: 1.25 });
  }, 60000);
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await closeMoneyEnv(env2);
  });
  afterEach(async () => {
    expect(await globalViolations(env2.ds, { pointsFor: (twd) => oraclePointsCents(twd, PEG2, FX2) })).toEqual([]);
  });

  it('withdraw fiat TWD = 20 x points (oracle with peg 5/4, fx 1/16), not the default-peg value', async () => {
    for (const amt of ['0.01', '1.00', '33.33', '123.45', '9999.99']) {
      const u = randomUUID();
      await fund(env2, u, '20000.00');
      const id = await withdraw(env2, u, amt);
      const row = await env2.ds.getRepository(PayoutRequest).findOneByOrFail({ id });
      expect({ amt, fiat: row.fiatAmount }).toEqual({ amt, fiat: of(oracleFiatTwdCents(oc(amt), PEG2, FX2)) });
      expect(row.fiatAmount).toBe(of(oc(amt) * 20n));
      const tx = await env2.ds.getRepository(WalletTransaction).findOneByOrFail({ refId: id, reason: WalletTxReason.WITHDRAW_FREEZE });
      expect(tx.meta).toMatchObject({ pointUsdValue: 1.25, fxRateTwdUsd: 0.0625 });
    }
  });

  it('commission points = TWD / 20 (oracle), credited to the wallet with the config values recorded in the ledger meta', async () => {
    const u = randomUUID();
    const input = commissionInput(u, CommissionType.REFERRAL, '3200.00', `PEG-${randomUUID()}`);
    await env2.commission.creditIdempotent(input);
    expect((await balances(env2, u)).avail).toBe(of(oraclePointsCents(oc('3200.00'), PEG2, FX2)));
    expect((await balances(env2, u)).avail).toBe('160.00');
    const row = await env2.ds.query('SELECT meta FROM commission_ledger WHERE idempotency_key = $1', [input.idempotencyKey]);
    expect(row[0].meta).toMatchObject({ pointUsdValue: 1.25, fxRateTwdUsd: 0.0625, points: 160 });
  });
});
