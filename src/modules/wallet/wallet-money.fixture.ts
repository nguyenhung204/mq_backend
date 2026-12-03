import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { DomainException } from '../../common/errors/domain.exceptions';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { CommissionLedgerService } from '../commission/commission-ledger.service';
import { SellerPayoutItem } from '../finance/entities/seller-payout-item.entity';
import { SellerPayout } from '../finance/entities/seller-payout.entity';
import { SellerSettlement } from '../orders/entities/seller-settlement.entity';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import { WalletAdjustService } from './wallet-adjust.service';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletPayoutService } from './wallet-payout.service';

/**
 * Shared fixture + INDEPENDENT oracle for the system-wide wallet / money specs (job "kiem thu toan he thong", area B).
 * The oracle below works on decimal strings and BigInt cents only; it imports NO calculation function from production
 * code (money.util / points-conversion / ledger math are deliberately not used).
 */

export const MONEY_ENTITIES = [
  Wallet,
  WalletTransaction,
  PayoutRequest,
  CommissionLedger,
  SellerSettlement,
  SellerPayout,
  SellerPayoutItem,
];

// ---------------------------------------------------------------- oracle (BigInt cents)

/** "12.34" | "-0.5" | "7" -> 1234n (exactly 2 dp max; anything else throws: the oracle never rounds). */
export function oc(v: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(v.trim());
  if (!m) throw new Error(`oracle: not a 2dp decimal string: ${v}`);
  const cents = BigInt(m[2]) * 100n + BigInt((m[3] ?? '').padEnd(2, '0') || '0');
  return m[1] === '-' ? -cents : cents;
}

/** 1234n -> "12.34" */
export function of(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

/**
 * Withdraw points -> TWD, as exact rationals.  Spec: points * pointUsdValue / usdPerTwd, 2 dp, half up
 * (Off_Platform_Points_Baseline line 173: money_USD = points x 0.99999, then FX).
 * pegNum/pegDen and fxNum/fxDen are integers (peg = 99999/100000, usdPerTwd = 1/32 = 0.03125 is exact in binary
 * floating point, so production's float path has no representation drift against this oracle).
 */
export function oracleFiatTwdCents(
  ptsCents: bigint,
  peg: [bigint, bigint],
  usdPerTwd: [bigint, bigint],
): bigint {
  // fiatCents = ptsCents * peg / fx  (both ptsCents and fiatCents are in 1/100)
  const num = ptsCents * peg[0] * usdPerTwd[1];
  const den = peg[1] * usdPerTwd[0];
  return (num * 2n + den) / (2n * den); // half up (positive values only)
}

/** Commission TWD -> points (in 1/100), truncated to whole points (MQ-03): twd * usdPerTwd / peg. */
export function oraclePointsCents(
  twdCents: bigint,
  peg: [bigint, bigint],
  usdPerTwd: [bigint, bigint],
): bigint {
  return ((twdCents * usdPerTwd[0] * peg[1]) / (usdPerTwd[1] * peg[0] * 100n)) * 100n;
}

// ---------------------------------------------------------------- actors / stubs

export const actorOf = (id: string, roles: UserRole[] = [UserRole.BUYER]): AuthUser => ({
  id,
  email: `${id}@x.io`,
  roles,
  status: UserStatus.ACTIVE,
});
export const adminActor = (): AuthUser => actorOf(randomUUID(), [UserRole.SUPER_ADMIN]);

export const BANK = { bankName: 'B', accountNumber: '1', accountName: 'N' };

export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (v: T) => void;
}
export function deferred<T = void>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

export interface FakeGateway {
  calls: string[];
  /** when set, transfer() waits for it before answering (no sleep: the test opens the gate) */
  gate: Deferred | null;
  /** entered resolves when the first call is inside the gateway */
  entered: Deferred;
  mode: 'ok' | 'fail' | 'throw';
  transfer: (i: { payoutId: string }) => Promise<
    { success: true; gatewayRef: string } | { success: false; error: string }
  >;
}
export function fakeGateway(): FakeGateway {
  const g: FakeGateway = {
    calls: [],
    gate: null,
    entered: deferred(),
    mode: 'ok',
    transfer: async (i) => {
      g.calls.push(i.payoutId);
      g.entered.resolve();
      if (g.gate) await g.gate.promise;
      if (g.mode === 'throw') throw new Error('gateway timeout');
      if (g.mode === 'fail') return { success: false, error: 'bank said no' };
      return { success: true, gatewayRef: `REF-${i.payoutId.slice(0, 8)}` };
    },
  };
  return g;
}

export const USD_PER_TWD: [bigint, bigint] = [1n, 32n]; // 0.03125
export const PEG: [bigint, bigint] = [99999n, 100000n]; // 0.99999

export interface MoneyEnv {
  ds: DataSource;
  ledger: WalletLedgerService;
  payouts: WalletPayoutService;
  adjust: WalletAdjustService;
  commission: CommissionLedgerService;
  gateway: FakeGateway;
  audit: { info: jest.Mock; error: jest.Mock };
  notify: { toUser: jest.Mock; toPayoutStaff: jest.Mock };
}

export interface MoneyRates {
  /** USD per 1 TWD (production reads it from the FX service) */
  usdPerTwd: number;
  /** USD value of 1 point (production reads it from the finance config) */
  peg: number;
}

export async function openMoneyEnv(name: string, rates?: MoneyRates): Promise<MoneyEnv> {
  const ds = await openScratchDb(name, { entities: MONEY_ENTITIES, synchronize: true });
  return buildEnv(ds, rates);
}

export function buildEnv(ds: DataSource, rates: MoneyRates = { usdPerTwd: 1 / 32, peg: 0.99999 }): MoneyEnv {
  const ledger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
  const gateway = fakeGateway();
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = {
    toUser: jest.fn().mockResolvedValue(undefined),
    toPayoutStaff: jest.fn().mockResolvedValue(undefined),
  };
  const fx = { getLatestRates: async () => ({ rates: { USD: rates.usdPerTwd } }) };
  const cfg = { getPointUsdValue: async () => rates.peg };
  const payouts = new WalletPayoutService(
    ds.getRepository(PayoutRequest),
    ledger,
    { assertPin: async () => undefined } as never,
    notify as never,
    audit as never,
    gateway as never,
    fx as never,
    cfg as never,
  );
  const adjust = new WalletAdjustService(
    ledger,
    { findByIdOrFail: async (id: string) => ({ id }) } as never,
    notify as never,
    audit as never,
  );
  const commission = new CommissionLedgerService(
    ds.getRepository(CommissionLedger),
    ledger,
    notify as never,
    audit as never,
    fx as never,
    cfg as never,
  );
  return { ds, ledger, payouts, adjust, commission, gateway, audit, notify };
}

export async function closeMoneyEnv(env: MoneyEnv | undefined): Promise<void> {
  if (env) await dropScratchDb(env.ds);
}

export const fund = (env: MoneyEnv, userId: string, amount: string) =>
  env.ledger.credit({
    userId,
    amount,
    reason: WalletTxReason.ADJUST,
    refType: 'admin_adjust',
    refId: randomUUID(),
  });

export async function balances(env: MoneyEnv, userId: string): Promise<{ avail: string; frozen: string }> {
  const w = await env.ds.getRepository(Wallet).findOneByOrFail({ userId });
  return { avail: w.availableBalance, frozen: w.frozenBalance };
}

/** Create a PENDING withdrawal through the real service; returns the payout id. */
export async function withdraw(env: MoneyEnv, userId: string, amount: string): Promise<string> {
  const res = await env.payouts.create(actorOf(userId), { amount, bankInfo: BANK, pin: '123456' });
  return res.data.id;
}

export async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'OK';
  } catch (e) {
    if (e instanceof DomainException) return e.code;
    return `RAW:${(e as { code?: string }).code ?? (e as Error).name}`;
  }
}

// ---------------------------------------------------------------- global invariants

const OPEN_PAYOUT_STATUSES = ['PENDING', 'APPROVED', 'PROCESSING', 'PAID_UNRECONCILED'];
const COMMISSION_REASONS = ['REFERRAL', 'TEAM', 'GLOBAL'];

interface TxRow {
  meta: Record<string, unknown> | null;
  id: string;
  wallet_id: string;
  user_id: string;
  direction: 'IN' | 'OUT';
  reason: string;
  amount: string;
  available_after: string;
  frozen_after: string;
  ref_type: string | null;
  ref_id: string | null;
  counterparty_user_id: string | null;
}

/**
 * Whole-schema reconciliation. Returns a list of violations (empty = all hold). Rules:
 *  I1 wallet.available = sum(IN) - sum(OUT excluding WITHDRAW_COMPLETE); wallet.frozen = FREEZE - RELEASE - COMPLETE
 *     (wallet_ledger semantics: wallet-ledger.service.ts debitAvailable/releaseFrozen/completeFrozen)
 *  I2 frozen never negative; available negative only through a commission clawback (MQ-04; CHECK chk_wallets_frozen_non_negative)
 *  I3 frozen balance of a user = sum(amount) of that user's open payouts (PENDING/APPROVED/PROCESSING/PAID_UNRECONCILED)
 *  I4 dedupe per reason: payout_request: one FREEZE and at most one terminal move per payout, terminal move matches status;
 *     P2P: one IN + one OUT per pair id, same amount, crossed counterparties; commission credit: one tx per ledger row;
 *     commission reversal: one tx per reversal row; DIVIDEND: one tx per (ref_type, ref_id)
 *  I5 every commission ledger row has a source and a unique idempotency key; CREDITED <=> walletTxId; the wallet tx it points to
 *     exists, belongs to the beneficiary and carries the ledger row id
 *  I6 net commission: for every user, sum(commission wallet tx IN - OUT) = sum over ledger rows (credit rows +amount of their tx,
 *     reversal rows -amount of their tx) AND every commission-reason wallet tx is referenced by exactly one ledger row
 */
export async function globalViolations(
  ds: DataSource,
  opts: { pointsFor?: (twdCents: bigint) => bigint } = {},
): Promise<string[]> {
  const v: string[] = [];
  const wallets: Array<{ id: string; user_id: string; available_balance: string; frozen_balance: string }> =
    await ds.query('SELECT id, user_id, available_balance, frozen_balance FROM wallets');
  const txs: TxRow[] = await ds.query(
    `SELECT id, wallet_id, user_id, direction, reason, amount, available_after, frozen_after, ref_type, ref_id, counterparty_user_id, meta
       FROM wallet_transactions`,
  );
  const byWallet = new Map<string, TxRow[]>();
  for (const t of txs) {
    const arr = byWallet.get(t.wallet_id) ?? [];
    arr.push(t);
    byWallet.set(t.wallet_id, arr);
  }

  // I1, I2
  for (const w of wallets) {
    const list = byWallet.get(w.id) ?? [];
    let avail = 0n;
    let frozen = 0n;
    for (const t of list) {
      const a = oc(t.amount);
      if (t.direction === 'IN') avail += a;
      else if (t.reason !== 'WITHDRAW_COMPLETE') avail -= a;
      if (t.reason === 'WITHDRAW_FREEZE') frozen += a;
      if (t.reason === 'WITHDRAW_RELEASE' || t.reason === 'WITHDRAW_COMPLETE') frozen -= a;
      // MQ-04: only a commission clawback may take available (further) below zero
      const overdraft = t.direction === 'OUT' && oc(t.available_after) < 0n && (t.meta as { reversal?: boolean } | null)?.reversal !== true;
      if (overdraft || oc(t.frozen_after) < 0n) v.push(`I2 negative snapshot in tx ${t.id}`);
      if (a < 0n) v.push(`I2 negative amount in tx ${t.id}`);
    }
    if (avail !== oc(w.available_balance)) {
      v.push(`I1 wallet ${w.user_id} available ${w.available_balance} != sum(tx) ${of(avail)}`);
    }
    if (frozen !== oc(w.frozen_balance)) {
      v.push(`I1 wallet ${w.user_id} frozen ${w.frozen_balance} != sum(tx) ${of(frozen)}`);
    }
    if (oc(w.frozen_balance) < 0n) v.push(`I2 negative frozen ${w.user_id}`);
    if (list.length > 0) {
      const matchesLast = list.some(
        (t) => oc(t.available_after) === oc(w.available_balance) && oc(t.frozen_after) === oc(w.frozen_balance),
      );
      if (!matchesLast) v.push(`I1 wallet ${w.user_id}: no tx snapshot equals the current balance`);
    }
  }

  // I3 + I4 payouts
  const payouts: Array<{ id: string; user_id: string; amount: string; status: string }> = await ds.query(
    'SELECT id, user_id, amount, status FROM payout_requests',
  );
  const openByUser = new Map<string, bigint>();
  for (const p of payouts) {
    if (OPEN_PAYOUT_STATUSES.includes(p.status)) {
      openByUser.set(p.user_id, (openByUser.get(p.user_id) ?? 0n) + oc(p.amount));
    }
  }
  for (const w of wallets) {
    const open = openByUser.get(w.user_id) ?? 0n;
    if (open !== oc(w.frozen_balance)) {
      v.push(`I3 user ${w.user_id}: frozen ${w.frozen_balance} != open payouts ${of(open)}`);
    }
  }
  for (const p of payouts) {
    const rows = txs.filter((t) => t.ref_type === 'payout_request' && t.ref_id === p.id);
    const freeze = rows.filter((t) => t.reason === 'WITHDRAW_FREEZE');
    const release = rows.filter((t) => t.reason === 'WITHDRAW_RELEASE');
    const complete = rows.filter((t) => t.reason === 'WITHDRAW_COMPLETE');
    if (freeze.length !== 1) v.push(`I4 payout ${p.id}: ${freeze.length} FREEZE rows`);
    if (release.length + complete.length > 1) v.push(`I4 payout ${p.id}: more than one terminal move`);
    const wantRelease = p.status === 'REJECTED' || p.status === 'PAY_FAILED' ? 1 : 0;
    const wantComplete = p.status === 'COMPLETED' ? 1 : 0;
    if (release.length !== wantRelease) v.push(`I4 payout ${p.id} ${p.status}: ${release.length} RELEASE rows`);
    if (complete.length !== wantComplete) v.push(`I4 payout ${p.id} ${p.status}: ${complete.length} COMPLETE rows`);
    for (const t of rows) {
      if (oc(t.amount) !== oc(p.amount)) v.push(`I4 payout ${p.id}: tx ${t.id} amount ${t.amount} != ${p.amount}`);
    }
  }
  const orphanPayoutTx = txs.filter(
    (t) => t.ref_type === 'payout_request' && !payouts.some((p) => p.id === t.ref_id),
  );
  for (const t of orphanPayoutTx) v.push(`I4 wallet tx ${t.id} references missing payout ${t.ref_id}`);

  // I4 P2P
  const p2p = new Map<string, TxRow[]>();
  for (const t of txs.filter((x) => x.reason === 'P2P')) {
    const k = t.ref_id ?? 'null';
    p2p.set(k, [...(p2p.get(k) ?? []), t]);
  }
  for (const [pair, rows] of p2p) {
    const ins = rows.filter((r) => r.direction === 'IN');
    const outs = rows.filter((r) => r.direction === 'OUT');
    if (ins.length !== 1 || outs.length !== 1) {
      v.push(`I4 P2P pair ${pair}: ${ins.length} IN / ${outs.length} OUT`);
      continue;
    }
    if (oc(ins[0].amount) !== oc(outs[0].amount)) v.push(`I4 P2P pair ${pair}: amounts differ`);
    if (ins[0].counterparty_user_id !== outs[0].user_id || outs[0].counterparty_user_id !== ins[0].user_id) {
      v.push(`I4 P2P pair ${pair}: counterparties not crossed`);
    }
    if (ins[0].user_id === outs[0].user_id) v.push(`I4 P2P pair ${pair}: self transfer`);
  }

  // I4 commission + dividend per source
  const dupe = (filter: (t: TxRow) => boolean, label: string) => {
    const seen = new Set<string>();
    for (const t of txs.filter(filter)) {
      const k = `${t.ref_type}|${t.ref_id}`;
      if (seen.has(k)) v.push(`I4 ${label}: duplicate wallet tx for ${k}`);
      seen.add(k);
    }
  };
  dupe((t) => t.ref_type === 'commission_ledger', 'commission credit');
  dupe((t) => t.ref_type === 'commission_ledger_reverse', 'commission reversal');
  dupe((t) => t.reason === 'DIVIDEND', 'dividend');

  // I5 / I6 commission ledger
  const rows: Array<{
    id: string;
    type: string;
    beneficiary_user_id: string;
    source_order_id: string | null;
    period_year_month: string | null;
    payout_amount: string;
    status: string;
    wallet_tx_id: string | null;
    idempotency_key: string;
    meta: Record<string, unknown> | null;
  }> = await ds.query(
    `SELECT id, type, beneficiary_user_id, source_order_id, period_year_month, payout_amount, status, wallet_tx_id,
            idempotency_key, meta FROM commission_ledger`,
  );
  const keys = new Set<string>();
  const txById = new Map(txs.map((t) => [t.id, t]));
  const referenced = new Map<string, number>();
  const netLedger = new Map<string, bigint>();
  for (const r of rows) {
    if (keys.has(r.idempotency_key)) v.push(`I5 duplicate idempotency key ${r.idempotency_key}`);
    keys.add(r.idempotency_key);
    const isReversal = r.meta?.reversal === true;
    if (r.type === 'REFERRAL' && !r.source_order_id) v.push(`I5 REFERRAL row ${r.id} has no source order`);
    if ((r.type === 'TEAM' || r.type === 'GLOBAL') && !r.period_year_month) {
      v.push(`I5 ${r.type} row ${r.id} has no period`);
    }
    if (r.status === 'CREDITED' && !r.wallet_tx_id) v.push(`I5 CREDITED row ${r.id} without wallet tx`);
    if (r.status === 'PENDING' && r.wallet_tx_id) v.push(`I5 PENDING row ${r.id} already has a wallet tx`);
    if (!r.wallet_tx_id) continue;
    const t = txById.get(r.wallet_tx_id);
    if (!t) {
      v.push(`I5 row ${r.id} points to missing wallet tx ${r.wallet_tx_id}`);
      continue;
    }
    referenced.set(t.id, (referenced.get(t.id) ?? 0) + 1);
    if (t.user_id !== r.beneficiary_user_id) v.push(`I5 row ${r.id}: wallet tx belongs to another user`);
    if (!COMMISSION_REASONS.includes(t.reason)) v.push(`I5 row ${r.id}: wallet tx reason ${t.reason}`);
    if (isReversal) {
      if (t.direction !== 'OUT' || t.ref_type !== 'commission_ledger_reverse' || t.ref_id !== r.id) {
        v.push(`I5 reversal row ${r.id}: wrong wallet tx linkage`);
      }
      netLedger.set(t.user_id, (netLedger.get(t.user_id) ?? 0n) - oc(t.amount));
    } else {
      if (t.direction !== 'IN' || t.ref_type !== 'commission_ledger' || t.ref_id !== r.id) {
        v.push(`I5 credit row ${r.id}: wrong wallet tx linkage`);
      }
      if (opts.pointsFor && r.status === 'CREDITED' && !(r.meta && 'refund' in r.meta)) {
        const want = opts.pointsFor(oc(r.payout_amount));
        if (want !== oc(t.amount)) v.push(`I6 row ${r.id}: wallet ${t.amount} != oracle points ${of(want)}`);
      }
      netLedger.set(t.user_id, (netLedger.get(t.user_id) ?? 0n) + oc(t.amount));
    }
  }
  const netWallet = new Map<string, bigint>();
  for (const t of txs.filter((x) => COMMISSION_REASONS.includes(x.reason) && String(x.ref_type).startsWith('commission_ledger'))) {
    netWallet.set(t.user_id, (netWallet.get(t.user_id) ?? 0n) + (t.direction === 'IN' ? oc(t.amount) : -oc(t.amount)));
    if ((referenced.get(t.id) ?? 0) !== 1) v.push(`I6 commission wallet tx ${t.id} referenced ${referenced.get(t.id) ?? 0} times`);
  }
  for (const u of new Set([...netWallet.keys(), ...netLedger.keys()])) {
    if ((netWallet.get(u) ?? 0n) !== (netLedger.get(u) ?? 0n)) {
      v.push(`I6 user ${u}: ledger net ${of(netLedger.get(u) ?? 0n)} != wallet net ${of(netWallet.get(u) ?? 0n)}`);
    }
  }
  return v;
}
