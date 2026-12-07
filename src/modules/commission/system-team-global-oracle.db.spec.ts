import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Region } from '../regions/entities/region.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from './entities/quarterly-rank-snapshot.entity';
import { GlobalFundSettlement, SettlementBatch } from './entities/settlement-batch.entity';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';

/**
 * AREA C - TEAM (monthly, rank differential) and GLOBAL (quarterly, 6 funds x 2%) verified against an INDEPENDENT oracle.
 *
 * The oracle below is plain BigInt integer arithmetic written from the written rules. It imports NOTHING from
 * differential.engine / money-alloc / dividend-calc / refund-reversal-math / points-conversion / settlement-time.
 *
 * Sources (file -> clause):
 *  [SPEC]  handover-docs/Dac_ta_logic_thuong_toan_he_thong_MQ_Plaza.md
 *  [TECH]  handover-docs/MQ_Shop_Technical_Handover.md  section 5.6 "Cac loai hoa hong" / "Quy chung theo quy (GMT+8)"
 *  [CR1111] MQ_PLAZA_Phan_Tich_Thay_Doi_20261111.md  (sales base = price after discount of completed orders)
 *
 * Rule list used by the oracle:
 *  R-TEAM-1  [TECH 5.6] Team = chenh lech % giua rank cua ban va nguoi duoi, tinh THANG GMT+8.
 *  R-TEAM-2  the buyer ("leaf") earns no Team on his own purchases; walking up the referrer chain an upline earns
 *            volume * max(0, myRate - highestRatePaidBelow); the leaf's own rate seeds "highestRatePaidBelow".
 *            (an upline whose rank is not above everything below earns 0 - compression)
 *  R-TEAM-3  [CR1111 line 11/35, SPEC 13.2 default] volume = orders.subtotal (price after discount, no shipping),
 *            only orders with sales_eligible_at in the month and status <> REFUNDED [SPEC 4].
 *  R-TEAM-4  [2026-12-07] TEAM is summed over the month per upline, then cut ONCE to whole TWD. Rows stay one per leaf:
 *            each row gets its own whole part, the missing units go to the largest fractions (ties: smaller leaf id).
 *  R-GLB-1   [SPEC 2, 7 step 1] six funds, each = qualifying GMV of the quarter x 2% (Finance config, default 2%).
 *  R-GLB-2   [SPEC 3, 5] a member takes the fund of his rank and every lower fund (cumulative), rank = rank AT THE
 *            QUARTER SNAPSHOT (not the live rank, [SPEC 5 "Yeu cau ky thuat", 12 scenarios 1-2]).
 *  R-GLB-3   [SPEC 7 steps 2-3] each fund is split EQUALLY between members with rank >= tier.
 *  R-GLB-4   [SPEC 13.5 default in header] members whose status at the snapshot is not ACTIVE do not share.
 *  R-GLB-5   [SPEC 13.4 default] a fund without members is COMPANY_KEPT (no row is paid).
 *  R-GLB-6   [SPEC 13.6 default] split in cents; the leftover cents go +1 cent each to the first members ordered by
 *            user id (the written rules do not say who gets the leftover cent: the implemented default is the oracle).
 *  R-GLB-7   [SPEC 4 + 13.1] only orders with sales_eligible_at in the quarter [GMT+8] and status <> REFUNDED.
 *  R-GLB-8   [SPEC 6, 13.3] FX of the quarter is locked once, dated the first day after the quarter (weekend ->
 *            nearest earlier working day); a re-run never fetches another rate.
 *  R-IDEM    [SPEC 11, 12 scenario 6] re-running with unchanged input gives the same result, no duplicate payouts.
 *  R-WAL     ledger (TWD) -> wallet (PTS): one tx per credited row, 1 point = 1 TWD [2026-12-07].
 */

// ─── independent oracle ────────────────────────────────────────────────────────────────────────

const cents = (s: string): bigint => {
  const neg = s.startsWith('-');
  const [w, f = ''] = (neg ? s.slice(1) : s).split('.');
  const v = BigInt(w || '0') * 100n + BigInt(f.padEnd(2, '0').slice(0, 2));
  return neg ? -v : v;
};
const fmt = (c: bigint): string => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
/** MQ-03: whole TWD of a formula amount, in cents */
const whole = (c: bigint): bigint => (c / 100n) * 100n;
/** team % per rank in basis points (test configuration: rank table is Admin-configurable) */
const TEAM_BPS: Record<number, bigint> = {
  1: 0n, 2: 0n, 3: 200n, 4: 400n, 5: 600n, 6: 800n, 7: 1000n, 8: 1100n, 9: 1200n, 10: 1300n,
};
const teamBps = (rank: number): bigint => TEAM_BPS[rank] ?? 0n; // rank 0 (sub-account) and unknown ranks: 0%
const GLOBAL_TIERS = [5, 6, 7, 8, 9, 10];
const GLOBAL_BPS = 200n; // 2%

const TZ_MS = 8 * 3600_000; // GMT+8, no DST
const monthOf = (d: Date): string => {
  const x = new Date(d.getTime() + TZ_MS);
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
};
const quarterOf = (d: Date): string => {
  const x = new Date(d.getTime() + TZ_MS);
  return `${x.getUTCFullYear()}Q${Math.floor(x.getUTCMonth() / 3) + 1}`;
};

interface MUser { id: string; rank: number; status: string; ref: string | null; sub: boolean }
interface MOrder {
  id: string; buyer: string; subCents: bigint; shipCents: bigint; at: Date | null; status: string;
  disp?: { cur: string; rate: string; total: string };
}
const counted = (o: MOrder): boolean => o.at !== null && o.status !== 'REFUNDED';

interface ExpRow {
  /** TEAM only: the unrounded line in 1/1,000,000 TWD */
  exact?: bigint;
  type: 'TEAM' | 'GLOBAL'; key: string; ben: string; twd: bigint; base: bigint; rank: number;
  period: string; leaf?: string; tier?: number;
}

function oracleTeam(users: MUser[], orders: MOrder[], month: string): ExpRow[] {
  const byId = new Map(users.map((u) => [u.id, u]));
  const pv = new Map<string, bigint>();
  for (const o of orders) {
    if (counted(o) && monthOf(o.at!) === month) pv.set(o.buyer, (pv.get(o.buyer) ?? 0n) + o.subCents);
  }
  const rows: ExpRow[] = [];
  for (const [leafId, vol] of pv) {
    const leaf = byId.get(leafId)!;
    let paidBelow = teamBps(leaf.rank);
    const seen = new Set([leaf.id]);
    let cur = leaf.ref ? byId.get(leaf.ref) : undefined;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const r = teamBps(cur.rank);
      if (r > paidBelow) {
        const exact = vol * (r - paidBelow); // 1/1,000,000 TWD
        const formula = exact / 10000n; // cents
        if (formula > 0n) {
          rows.push({
            type: 'TEAM', key: `${month}|${cur.id}|${leaf.id}`, ben: cur.id, twd: 0n, exact, base: vol, rank: cur.rank,
            period: month, leaf: leaf.id,
          });
        }
        paidBelow = r;
      }
      cur = cur.ref ? byId.get(cur.ref) : undefined;
    }
  }
  // sum the month per upline, cut once, hand the units out to the largest fractions
  const UNIT = 1_000_000n;
  for (const ben of new Set(rows.map((x) => x.ben))) {
    const mine = rows.filter((x) => x.ben === ben).sort((x, y) => (x.leaf! < y.leaf! ? -1 : 1));
    for (const x of mine) x.twd = (x.exact! / UNIT) * 100n;
    let left = mine.reduce((a, x) => a + x.exact!, 0n) / UNIT - mine.reduce((a, x) => a + x.twd, 0n) / 100n;
    const byFraction = [...mine].sort((x, y) => Number((y.exact! % UNIT) - (x.exact! % UNIT)));
    for (const x of byFraction) {
      if (left <= 0n) break;
      x.twd += 100n;
      left -= 1n;
    }
  }
  return rows;
}

interface ExpTier { tier: number; status: 'PAID' | 'COMPANY_KEPT'; eligible: number; paid: bigint }
function oracleGlobal(snap: MUser[], orders: MOrder[], quarter: string) {
  let gmv = 0n;
  for (const o of orders) if (counted(o) && quarterOf(o.at!) === quarter) gmv += o.subCents;
  const pool = (gmv * GLOBAL_BPS) / 10000n;
  const rows: ExpRow[] = [];
  const tiers: ExpTier[] = [];
  for (const tier of GLOBAL_TIERS) {
    const elig = snap
      .filter((u) => u.status === 'ACTIVE' && u.rank >= tier)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (elig.length === 0) { tiers.push({ tier, status: 'COMPANY_KEPT', eligible: 0, paid: 0n }); continue; }
    const n = BigInt(elig.length);
    const base = pool / n;
    const rem = Number(pool % n);
    let paid = 0n;
    elig.forEach((u, i) => {
      if (base + (i < rem ? 1n : 0n) <= 0n) return;
      const twd = whole(base); // everybody the same whole amount
      paid += twd;
      rows.push({
        type: 'GLOBAL', key: `${quarter}|${tier}|${u.id}`, ben: u.id, twd, base: pool, rank: u.rank,
        period: quarter, tier,
      });
    });
    tiers.push({ tier, status: 'PAID', eligible: elig.length, paid });
  }
  return { gmv, pool, rows, tiers };
}

// ─── deterministic generator (own PRNG, fixed seed) ────────────────────────────────────────────

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (n: number, w: number) => n.toString(16).padStart(w, '0');
const fixedId = (n: number) => `00000000-0000-4000-8000-${hex(n, 12)}`;

// ─── spec ──────────────────────────────────────────────────────────────────────────────────────

const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('AREA C - TEAM monthly + GLOBAL quarterly vs independent BigInt oracle (real DB)', () => {
  jest.setTimeout(300000);
  let ds: DataSource;
  let closureSvc: MlmClosureService;
  let walletLedger: WalletLedgerService;
  let commissions: CommissionLedgerService;
  let monthly: MonthlyCommissionJob;
  let quarterly: QuarterlyGlobalFundJob;
  // as the crons do: the 00:00 capture, then the 02:00 run (runForQuarter refuses a closed quarter with no snapshot)
  const runQuarter = async (key: string) => {
    await quarterly.ensureRankSnapshot(key);
    return quarterly.runForQuarter(key);
  };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const asOfCalls: Date[] = [];
  const fxStub = {
    getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.0312 }, asOf: '2026-11-22T00:00:00.000Z' }),
    resolveRatesAsOf: async (asOf: Date) => {
      asOfCalls.push(asOf);
      return {
        rates: { TWD: 1, USD: 0.0312, MYR: 0.14, SGD: 0.042, VND: 780 },
        source: 'stub',
        asOf: asOf.toISOString(),
      };
    },
  };
  const financeStub = { getGlobalFundPercent: async () => 0.02 };
  // mirrors MlmRankConfigService.getRateTable: team = teamPercent / 100
  const rateTable = new Map<number, { team: number; referral: number }>(
    Object.entries(TEAM_BPS).map(([r, bps]) => [Number(r), { team: Number(bps) / 10000, referral: 0 }]),
  );
  const rankConfigStub = { getRateTable: async () => rateTable, getGlobalFundTiers: async () => GLOBAL_TIERS };

  beforeAll(async () => {
    ds = await openScratchDb('t_team_global_oracle', {
      entities: [
        User, MlmClosure, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, CommissionLedger,
        CommissionBaseOrder, MonthlyVolumeSnapshot, SettlementBatch, GlobalFundSettlement, QuarterlyRankSnapshot,
        QuarterlyFxLock, Region,
      ],
      synchronize: true,
    });
    closureSvc = new MlmClosureService(ds.getRepository(MlmClosure));
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
    commissions = new CommissionLedgerService(
      ds.getRepository(CommissionLedger), walletLedger, notify as never, audit as never,
    );
    monthly = new MonthlyCommissionJob(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(MlmClosure),
      ds.getRepository(MonthlyVolumeSnapshot), ds.getRepository(CommissionLedger), ds.getRepository(SettlementBatch),
      commissions, rankConfigStub as never, audit as never, notify as never,
      { get: async () => false } as never,
    );
    quarterly = new QuarterlyGlobalFundJob(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(CommissionLedger),
      ds.getRepository(SettlementBatch), ds.getRepository(GlobalFundSettlement),
      ds.getRepository(QuarterlyRankSnapshot), ds.getRepository(QuarterlyFxLock),
      commissions, rankConfigStub as never, financeStub as never, fxStub as never, audit as never, notify as never,
    );
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_team_global_oracle');
  });
  beforeEach(async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    asOfCalls.length = 0;
    const tables = ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ');
    await ds.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei')`);
  });

  // ── world builders ───────────────────────────────────────────────────────────────────────────

  async function insertWorld(users: MUser[], orders: MOrder[]) {
    for (const u of users) {
      await ds.getRepository(User).insert({
        id: u.id, email: `${u.id}@mq.test`, passwordHash: 'h', fullName: u.id.slice(-6),
        roles: [UserRole.BUYER], status: u.status, mlmRank: u.rank, referrerId: u.ref, regionCode: 'TW',
        ...(u.sub ? { parentAccountId: u.ref, rootAccountId: u.ref } : {}),
      } as never);
      await walletLedger.ensureWallet(u.id);
      await closureSvc.syncOnRegister(u.id, u.ref);
    }
    const shop = randomUUID();
    for (let i = 0; i < orders.length; i += 100) {
      await ds.getRepository(Order).insert(
        orders.slice(i, i + 100).map((o) => ({
          id: o.id, code: `T${o.id.slice(-10)}`, regionCode: 'TW', buyerId: o.buyer, shopId: shop, status: o.status,
          paymentMethod: 'BANK_TRANSFER', subtotal: fmt(o.subCents), shippingFee: fmt(o.shipCents),
          total: fmt(o.subCents + o.shipCents), currency: 'TWD',
          displayCurrency: o.disp?.cur ?? null, fxRate: o.disp?.rate ?? null, displayTotal: o.disp?.total ?? null,
          salesEligibleAt: o.at, shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
        })) as never,
      );
    }
  }

  const mkOrder = (seq: number, buyer: string, sub: string, ship: string, at: string | null, status = 'DELIVERED', disp?: MOrder['disp']): MOrder => ({
    id: `10000000-0000-4000-8000-${hex(seq, 12)}`, buyer, subCents: cents(sub), shipCents: cents(ship),
    at: at ? new Date(at) : null, status, disp,
  });

  // ── verification (ledger + wallet vs oracle rows) ────────────────────────────────────────────

  async function verifyAgainst(exp: ExpRow[], label: string) {
    const ledger = await ds.getRepository(CommissionLedger).find();
    const txs = await ds.getRepository(WalletTransaction).find();
    const txById = new Map(txs.map((t) => [t.id, t]));
    const actual = new Map<string, CommissionLedger>();
    const problems: string[] = [];
    for (const r of ledger) {
      const key = (r.type as string) === 'TEAM'
        ? `${r.periodYearMonth}|${r.beneficiaryUserId}|${r.branchRootUserId}`
        : `${r.periodYearMonth}|${(r.meta as { tier: number }).tier}|${r.beneficiaryUserId}`;
      if (actual.has(key)) problems.push(`duplicate ledger row ${key}`);
      actual.set(key, r);
    }
    const expMap = new Map(exp.map((e) => [e.key, e]));
    for (const k of actual.keys()) if (!expMap.has(k)) problems.push(`extra ledger row ${k} = ${actual.get(k)!.payoutAmount}`);
    const balances = new Map<string, bigint>();
    let sumTwd = 0n;
    let sumPts = 0n;
    for (const e of exp) {
      const r = actual.get(e.key);
      if (!r) { problems.push(`missing ledger row ${e.key} (oracle ${fmt(e.twd)})`); continue; }
      if (cents(r.payoutAmount) !== e.twd) problems.push(`${e.key} payout ${r.payoutAmount} != oracle ${fmt(e.twd)}`);
      if (cents(r.baseAmount) !== e.base) problems.push(`${e.key} base ${r.baseAmount} != oracle ${fmt(e.base)}`);
      if (r.beneficiaryRank !== e.rank) problems.push(`${e.key} rank ${r.beneficiaryRank} != oracle ${e.rank}`);
      if (e.twd === 0n) {
        // below one point (MQ-03): the row is kept as VOID, nothing reaches the wallet
        if ((r.status as string) !== 'VOID' || r.walletTxId) problems.push(`${e.key} below one point but ${r.status}`);
        continue;
      }
      if ((r.status as string) !== 'CREDITED') problems.push(`${e.key} status ${r.status}`);
      const tx = r.walletTxId ? txById.get(r.walletTxId) : undefined;
      if (!tx) { problems.push(`${e.key} has no wallet tx`); continue; }
      const p = e.twd;
      if (cents(tx.amount) !== p) problems.push(`${e.key} wallet ${tx.amount} != oracle ${fmt(p)} PTS`);
      if (tx.userId !== e.ben || tx.refId !== r.id || (tx.reason as string) !== e.type) problems.push(`${e.key} wallet tx link wrong`);
      balances.set(e.ben, (balances.get(e.ben) ?? 0n) + p);
      sumTwd += e.twd;
      sumPts += p;
    }
    // ledger net == wallet movement
    const paidRows = exp.filter((e) => e.twd > 0n).length;
    if (txs.length !== paidRows) problems.push(`wallet tx count ${txs.length} != oracle paid rows ${paidRows}`);
    const txSum = txs.reduce((a, t) => a + cents(t.amount), 0n);
    if (txSum !== sumPts) problems.push(`sum wallet tx ${fmt(txSum)} != oracle points ${fmt(sumPts)}`);
    const ledgerSum = ledger.reduce((a, r) => a + cents(r.payoutAmount), 0n);
    if (ledgerSum !== sumTwd) problems.push(`sum ledger ${fmt(ledgerSum)} != oracle ${fmt(sumTwd)}`);
    const wallets = await ds.query('SELECT user_id, available_balance, frozen_balance FROM wallets');
    for (const w of wallets) {
      const want = balances.get(w.user_id) ?? 0n;
      if (cents(w.available_balance) !== want) problems.push(`wallet ${w.user_id.slice(-6)} ${w.available_balance} != oracle ${fmt(want)}`);
      if (cents(w.available_balance) < 0n || cents(w.frozen_balance) < 0n) problems.push(`negative wallet ${w.user_id}`);
    }
    expect({ label, problems: problems.slice(0, 20), n: problems.length }).toEqual({ label, problems: [], n: 0 });
    return { ledger: ledger.length, txs: txs.length, sumTwd, sumPts };
  }

  async function verifySettlements(quarter: string, g: ReturnType<typeof oracleGlobal>) {
    const rows = await ds.getRepository(GlobalFundSettlement).find({ where: { periodYearMonth: quarter } });
    const got = rows
      .map((r) => ({ tier: r.tier, status: r.status, eligible: r.eligibleCount, paid: cents(r.paidTotal!), gmv: cents(r.gmvTwd!), pool: cents(r.poolAmount) }))
      .sort((a, b) => a.tier - b.tier);
    const want = g.tiers.map((t) => ({ tier: t.tier, status: t.status, eligible: t.eligible, paid: t.paid, gmv: g.gmv, pool: g.pool }));
    expect(got).toEqual(want);
  }

  const snapshotRows = async () => ({
    ledger: (await ds.query('SELECT id, idempotency_key, payout_amount, status, wallet_tx_id FROM commission_ledger ORDER BY idempotency_key')) as unknown[],
    txs: (await ds.query('SELECT id, user_id, amount FROM wallet_transactions ORDER BY id')) as unknown[],
    wallets: (await ds.query('SELECT user_id, available_balance FROM wallets ORDER BY user_id')) as unknown[],
  });

  // ── small, hand-checkable world ──────────────────────────────────────────────────────────────
  // ids ...01..0a. Tree (referrer): A(r10) <- B(r7) <- C(r5) <- D(r3) <- E(r1) <- S(r0, sub-account of E);
  //   G(r6) <- C ; H(r2) <- D ; F(r9) <- A ; L(r8, LOCKED) <- A
  const A = fixedId(1), B = fixedId(2), C = fixedId(3), D = fixedId(4), E = fixedId(5), S = fixedId(6);
  const G = fixedId(7), H = fixedId(8), F = fixedId(9), L = fixedId(10);
  const smallUsers = (): MUser[] => [
    { id: A, rank: 10, status: 'ACTIVE', ref: null, sub: false },
    { id: B, rank: 7, status: 'ACTIVE', ref: A, sub: false },
    { id: C, rank: 5, status: 'ACTIVE', ref: B, sub: false },
    { id: D, rank: 3, status: 'ACTIVE', ref: C, sub: false },
    { id: E, rank: 1, status: 'ACTIVE', ref: D, sub: false },
    { id: S, rank: 0, status: 'ACTIVE', ref: E, sub: true },
    { id: G, rank: 6, status: 'ACTIVE', ref: C, sub: false },
    { id: H, rank: 2, status: 'ACTIVE', ref: D, sub: false },
    { id: F, rank: 9, status: 'ACTIVE', ref: A, sub: false },
    { id: L, rank: 8, status: 'LOCKED', ref: A, sub: false },
  ];
  // Times are GMT+8 boundaries written as UTC instants: 2026-07-31T16:00:00Z = 2026-08-01 00:00 Taipei.
  const smallOrders = (): MOrder[] => [
    mkOrder(1, E, '12000.00', '100.00', '2026-07-05T03:00:00.000Z'),
    mkOrder(2, E, '3000.00', '0.00', '2026-07-20T10:00:00.000Z'),
    mkOrder(3, E, '4444.00', '60.00', '2026-07-31T16:00:00.000Z'), // first ms of AUGUST (Taipei)
    mkOrder(4, S, '5000.00', '0.00', '2026-07-12T02:00:00.000Z'),
    mkOrder(5, S, '2556.00', '0.00', '2026-09-30T15:59:59.999Z'), // last ms of Q3 / SEPTEMBER
    mkOrder(6, S, '8888.00', '0.00', '2026-06-30T15:59:59.999Z'), // last ms of Q2: not in July, not in Q3
    mkOrder(7, G, '10000.00', '150.00', '2026-07-15T02:00:00.000Z', 'DELIVERED', { cur: 'VND', rate: '780', total: '7800000' }),
    mkOrder(8, G, '77777.00', '0.00', null), // delivered but not yet sales-eligible
    mkOrder(9, H, '1000.00', '0.00', '2026-07-02T02:00:00.000Z'),
    mkOrder(10, F, '10000.00', '0.00', '2026-07-31T15:59:59.999Z'), // last ms of JULY
    mkOrder(11, E, '99999.00', '0.00', '2026-07-10T02:00:00.000Z', 'REFUNDED'), // refunded: never counted
    mkOrder(12, H, '6666.00', '0.00', '2026-09-30T16:00:00.000Z'), // first ms of Q4
  ];

  it('TEAM small: hand-checked July/Aug/Sep rows (sub-account leaf, compression, month edges, ship ignored)', async () => {
    const users = smallUsers();
    const orders = smallOrders();
    await insertWorld(users, orders);
    // HAND CALC (volume = subtotal, rates r3 2% r5 6% r6 8% r7 10% r9 12% r10 13%; leaf seeds "paid below"):
    //  July  E 15000.00 : D 2%=300.00  C 4%=600.00  B 4%=600.00  A 3%=450.00
    //        S  5000.00 (sub, r0): E 0 | D 100.00 C 200.00 B 200.00 A 150.00
    //        G 10000.00 (r6 8%): C (6% < 8%) 0 | B 2%=200.00 A 3%=300.00
    //        H  1000.00 (r2): D 20.00 C 40.00 B 40.00 A 30.00
    //        F 10000.00 (r9 12%): A 1%=100.00
    //  Summed per upline then cut: A 450+150+300+30+100 = 1030  B 600+200+200+40 = 1040  C 600+200+40 = 840  D 300+100+20 = 420 (15 rows)
    //  Aug   E 4444.00: D 88 C 177 B 177 A 133 ; Sep S 2556.00: D 51 C 102 B 102 A 76
    const hand: Record<string, Record<string, string>> = {
      '2026-07': { [A]: '1030.00', [B]: '1040.00', [C]: '840.00', [D]: '420.00' },
      '2026-08': { [A]: '133.00', [B]: '177.00', [C]: '177.00', [D]: '88.00' },
      '2026-09': { [A]: '76.00', [B]: '102.00', [C]: '102.00', [D]: '51.00' },
    };
    const exp: ExpRow[] = [];
    for (const m of ['2026-07', '2026-08', '2026-09']) {
      const rows = oracleTeam(users, orders, m);
      const perBen = new Map<string, bigint>();
      for (const r of rows) perBen.set(r.ben, (perBen.get(r.ben) ?? 0n) + r.twd);
      expect(Object.fromEntries([...perBen].map(([k, v]) => [k, fmt(v)]))).toEqual(hand[m]); // oracle == hand numbers
      expect(rows.length).toBe(m === '2026-07' ? 15 : 4);
      exp.push(...rows);
      expect((await monthly.runForMonth(m)).status).toBe('COMPLETED');
    }
    const r = await verifyAgainst(exp, 'small TEAM');
    expect(r.ledger).toBe(23);
    // nobody who is not an upline earns; leaves/subs/L/F-only-chain earn nothing in July except A
    const earners = await ds.query(`SELECT DISTINCT beneficiary_user_id b FROM commission_ledger`);
    expect(earners.map((x: { b: string }) => x.b).sort()).toEqual([A, B, C, D]);
  });

  it('GLOBAL small: 48000.00 GMV, 6 funds x 960.00, cumulative by rank, hand-checked per member', async () => {
    const users = smallUsers();
    const orders = smallOrders();
    await insertWorld(users, orders);
    // HAND CALC: Q3 GMV = 12000+3000+4444+5000+2556+10000+1000+10000 = 48000.00 (ship, refunded, null, Q2 and Q4 orders out)
    //  fund = 48000.00 x 2% = 960.00 each.  L (r8) is LOCKED: not counted.
    //  tier5 {A,B,C,G,F}=5 -> 192.00 | tier6 {A,B,G,F}=4 -> 240.00 | tier7 {A,B,F}=3 -> 320.00
    //  tier8 {A,F}=2 -> 480.00 | tier9 {A,F}=2 -> 480.00 | tier10 {A}=1 -> 960.00
    //  A 2672.00  B 752.00  C 192.00  G 432.00  F 1712.00   (sum 5760.00 = 6 x 960.00)
    const g = oracleGlobal(users, orders, '2026Q3');
    expect(fmt(g.gmv)).toBe('48000.00');
    expect(fmt(g.pool)).toBe('960.00');
    const per = new Map<string, bigint>();
    for (const r of g.rows) per.set(r.ben, (per.get(r.ben) ?? 0n) + r.twd);
    expect(Object.fromEntries([...per].map(([k, v]) => [k, fmt(v)]))).toEqual({
      [A]: '2672.00', [B]: '752.00', [C]: '192.00', [G]: '432.00', [F]: '1712.00',
    });
    expect((await runQuarter('2026Q3')).status).toBe('COMPLETED');
    await verifyAgainst(g.rows, 'small GLOBAL');
    await verifySettlements('2026Q3', g);
  });

  it('acceptance 1.5 (2026-12-07): TEAM month of 10 lines of 30.40 TWD each pays 304, not 300', async () => {
    const Y = fixedId(0xc0);
    const leaves = Array.from({ length: 10 }, (_, i) => fixedId(0xc1 + i));
    const users: MUser[] = [
      { id: Y, rank: 7, status: 'ACTIVE', ref: null, sub: false },
      ...leaves.map((id) => ({ id, rank: 1, status: 'ACTIVE', ref: Y, sub: false })),
    ];
    // rank 7 = 10%: 304.00 x 10% = 30.40
    const orders = leaves.map((id, i) => mkOrder(i + 1, id, '304.00', '0.00', '2026-07-10T02:00:00.000Z'));
    await insertWorld(users, orders);
    const team = oracleTeam(users, orders, '2026-07');
    expect(team.map((r) => fmt(r.twd))).toEqual([...Array(4).fill('31.00'), ...Array(6).fill('30.00')]);
    await monthly.runForMonth('2026-07');
    await verifyAgainst(team, 'sum then cut');
    expect((await ds.query(`SELECT SUM(amount)::text AS s FROM wallet_transactions WHERE user_id = $1`, [Y]))[0].s).toBe('304.00');
  });

  it('GLOBAL leftover: 1000.00 pool over 3 and 7 members, everyone the same whole share, the rest is not paid; empty fund is COMPANY_KEPT', async () => {
    // 7 members ids ...a1..a7; ranks 5,5,5,5,6,6,9 ; GMV 50000.00 -> every fund 1000.00
    const ids = [1, 2, 3, 4, 5, 6, 7].map((i) => fixedId(0xa0 + i));
    const ranks = [5, 5, 5, 5, 6, 6, 9];
    const users: MUser[] = ids.map((id, i) => ({ id, rank: ranks[i], status: 'ACTIVE', ref: null, sub: false }));
    const orders = [mkOrder(1, ids[0], '50000.00', '0.00', '2026-08-10T02:00:00.000Z')];
    await insertWorld(users, orders);
    // HAND CALC: tier5 n=7: 1000.00/7 = 142.857..: everyone 142, 994 paid, 6 stays with the company
    //  tier6 n=3 (a5,a6,a7): 333 each, 999 paid, 1 stays with the company (ticket MQ-03 example)
    //  tier7,8,9 n=1 (a7): 1000.00 each ; tier10 n=0 -> COMPANY_KEPT, 0 paid
    const g = oracleGlobal(users, orders, '2026Q3');
    const t5 = g.rows.filter((r) => r.tier === 5).map((r) => fmt(r.twd));
    expect(t5).toEqual(Array(7).fill('142.00'));
    expect(g.rows.filter((r) => r.tier === 6).map((r) => fmt(r.twd))).toEqual(['333.00', '333.00', '333.00']);
    expect(g.tiers[5]).toEqual({ tier: 10, status: 'COMPANY_KEPT', eligible: 0, paid: 0n });
    await runQuarter('2026Q3');
    await verifyAgainst(g.rows, 'leftover GLOBAL');
    await verifySettlements('2026Q3', g);
    // paid per fund: eligible x floor(pool / eligible); never above the pool
    expect(g.tiers.map((t) => t.paid)).toEqual([99400n, 99900n, 100000n, 100000n, 100000n, 0n]);
    const kept = await ds.getRepository(GlobalFundSettlement).findOneOrFail({ where: { periodYearMonth: '2026Q3', tier: 10 } });
    expect(kept.status).toBe('COMPANY_KEPT');
    expect(kept.poolAmount).toBe('1000.00');
    expect(await ds.getRepository(CommissionLedger).count()).toBe(g.rows.length);
  });

  it('GLOBAL rank = snapshot at quarter end, not the rank when the admin runs (late run, promotion/demotion/lock after)', async () => {
    const users = smallUsers();
    const orders = smallOrders();
    await insertWorld(users, orders);
    // quarter closes: the 00:00 cron freezes ranks ([SPEC 5], cron captureScheduled -> ensureRankSnapshot)
    const snap = await quarterly.ensureRankSnapshot('2026Q3');
    expect(snap).toHaveLength(users.length);
    // ... afterwards ranks move: E promoted to 10, A demoted to 3, F locked, H promoted to 9 ([SPEC 12] scenarios 1 and 2)
    await ds.query(`UPDATE users SET mlm_rank = 10 WHERE id = $1`, [E]);
    await ds.query(`UPDATE users SET mlm_rank = 3 WHERE id = $1`, [A]);
    await ds.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [F]);
    await ds.query(`UPDATE users SET mlm_rank = 9 WHERE id = $1`, [H]);
    const g = oracleGlobal(users, orders, '2026Q3'); // oracle uses the ranks of the freeze
    expect(g.rows.some((r) => r.ben === E || r.ben === H)).toBe(false);
    expect(g.rows.some((r) => r.ben === A)).toBe(true);
    await runQuarter('2026Q3');
    await verifyAgainst(g.rows, 'snapshot GLOBAL');
    await verifySettlements('2026Q3', g);
    const ledgerRanks = await ds.query(`SELECT beneficiary_user_id b, MAX(beneficiary_rank) r FROM commission_ledger GROUP BY 1`);
    expect(ledgerRanks.find((x: { b: string }) => x.b === A).r).toBe(10); // paid with rank 10 (snapshot), not 3 (live)
  });

  it('GLOBAL FX lock: dated the first day after the quarter, taken once, never re-fetched; weekend date falls back to a working day', async () => {
    const users = smallUsers();
    await insertWorld(users, smallOrders());
    await runQuarter('2026Q3');
    const lock = await ds.getRepository(QuarterlyFxLock).findOneOrFail({ where: { periodKey: '2026Q3' } });
    // [SPEC 6]: rate date = day right after the quarter end = 2026-10-01 (Thu) 00:00 Taipei = 2026-09-30T16:00:00Z
    expect(lock.fxDate.toISOString()).toBe('2026-09-30T16:00:00.000Z');
    // Thu is a working day: the rate asked for is the END of 2026-10-01 Taipei = 2026-10-01T15:59:59.999Z
    expect(asOfCalls.map((d) => d.toISOString())).toEqual(['2026-10-01T15:59:59.999Z']);
    expect(lock.asOf.toISOString()).toBe('2026-10-01T15:59:59.999Z');
    const metas = await ds.query(`SELECT DISTINCT meta->>'fxAsOf' AS f FROM commission_ledger`);
    expect(metas).toEqual([{ f: '2026-10-01T15:59:59.999Z' }]);
    // a forced re-run (batch FAILED, funds not yet settled) must not fetch a new rate
    await ds.query(`UPDATE settlement_batches SET status = 'FAILED'`);
    await ds.query(`DELETE FROM global_fund_settlements`);
    await runQuarter('2026Q3');
    expect(asOfCalls).toHaveLength(1);
    // [SPEC 13.3 default]: 2023Q1 ends Fri 2023-03-31, the next day Sat 2023-04-01 is a weekend -> nearest earlier working day (Fri)
    const wk = await quarterly.ensureFxLock('2023Q1');
    expect(wk.fxDate.toISOString()).toBe('2023-03-31T16:00:00.000Z'); // intended = Sat 00:00 Taipei
    expect(asOfCalls[1].toISOString()).toBe('2023-03-31T15:59:59.999Z'); // end of Fri 2023-03-31 Taipei
  });

  it('quarter not yet closed is skipped and pays nothing', async () => {
    await insertWorld(smallUsers(), smallOrders());
    const r = await quarterly.runForQuarter('2099Q4');
    expect(r.status).toBe('SKIPPED_QUARTER_OPEN');
    expect(await ds.getRepository(CommissionLedger).count()).toBe(0);
    expect(await ds.getRepository(GlobalFundSettlement).count()).toBe(0);
  });

  it('idempotent: same period twice is skipped; a forced re-run (batch FAILED, funds deleted) creates no new row, no new wallet tx', async () => {
    const users = smallUsers();
    const orders = smallOrders();
    await insertWorld(users, orders);
    const exp: ExpRow[] = [];
    for (const m of ['2026-07', '2026-08', '2026-09']) {
      exp.push(...oracleTeam(users, orders, m));
      await monthly.runForMonth(m);
    }
    exp.push(...oracleGlobal(users, orders, '2026Q3').rows);
    await runQuarter('2026Q3');
    await verifyAgainst(exp, 'before re-run');
    const before = await snapshotRows();
    // (a) plain re-run: the completed batch is honoured
    for (const m of ['2026-07', '2026-08', '2026-09']) expect((await monthly.runForMonth(m)).status).toBe('SKIPPED_ALREADY_COMPLETED');
    expect((await runQuarter('2026Q3')).status).toBe('SKIPPED_ALREADY_COMPLETED');
    expect(await snapshotRows()).toEqual(before);
    // (b0) batch lock opened again but the six fund settlements still stand: they are not settled twice
    await ds.query(`UPDATE settlement_batches SET status = 'FAILED'`);
    await runQuarter('2026Q3');
    expect(await ds.getRepository(GlobalFundSettlement).count()).toBe(6);
    expect(await snapshotRows()).toEqual(before);
    // (b) forced: batch lock opened again, GLOBAL funds forgotten -> only the per-row idempotency key protects the money
    await ds.query(`UPDATE settlement_batches SET status = 'FAILED'`);
    await ds.query(`DELETE FROM global_fund_settlements`);
    for (const m of ['2026-07', '2026-08', '2026-09']) await monthly.runForMonth(m);
    await runQuarter('2026Q3');
    expect(await snapshotRows()).toEqual(before);
    await verifyAgainst(exp, 'after forced re-run');
    // (c) ranks and a snapshot-relevant status change after the freeze do not change a re-run either
    await ds.query(`UPDATE settlement_batches SET status = 'FAILED' WHERE policy_key LIKE 'quarterly%'`);
    await ds.query(`DELETE FROM global_fund_settlements`);
    await ds.query(`UPDATE users SET mlm_rank = 10 WHERE id = $1`, [E]);
    await runQuarter('2026Q3');
    expect(await snapshotRows()).toEqual(before);
  });

  // Former half-cent ties. MQ-03: every bonus is cut to whole units, never rounded up ([SPEC 10] still forbids floating
  // point for money: the cut is done once, on integers).
  const tieWorld = async (rankLeaf: number, rankUp: number, sub: string, sub2?: string) => {
    const X = fixedId(0xb1), Y = fixedId(0xb2);
    const users: MUser[] = [
      { id: Y, rank: rankUp, status: 'ACTIVE', ref: null, sub: false },
      { id: X, rank: rankLeaf, status: 'ACTIVE', ref: Y, sub: false },
    ];
    const orders = [mkOrder(1, X, sub, '0.00', '2026-07-10T02:00:00.000Z')];
    if (sub2) orders.push(mkOrder(2, X, sub2, '0.00', '2026-08-10T02:00:00.000Z'));
    await insertWorld(users, orders);
    return { users, orders };
  };

  it('TEAM 1234.50 x 13% = 160.485 -> 160', async () => {
    const { users, orders } = await tieWorld(1, 10, '1234.50');
    const team = oracleTeam(users, orders, '2026-07');
    expect(team.map((r) => fmt(r.twd))).toEqual(['160.00']);
    await monthly.runForMonth('2026-07');
    await verifyAgainst(team, 'tie up');
  });

  it('TEAM 1234.50 x 11% = 135.795 -> 135', async () => {
    const { users, orders } = await tieWorld(1, 8, '1234.50');
    const team = oracleTeam(users, orders, '2026-07');
    expect(team.map((r) => fmt(r.twd))).toEqual(['135.00']);
    await monthly.runForMonth('2026-07');
    await verifyAgainst(team, 'tie down');
  });

  it('GLOBAL fund GMV 1235.75 x 2% = 24.715 -> 24.71, the share is cut to 24', async () => {
    const { users, orders } = await tieWorld(1, 10, '1234.50', '1.25');
    const g = oracleGlobal(users, orders, '2026Q3');
    expect(fmt(g.pool)).toBe('24.71');
    await runQuarter('2026Q3');
    await verifyAgainst(g.rows, 'tie fund');
  });

  // ── LARGE deterministic world: ~50 accounts, ~200 orders, fixed seed ─────────────────────────

  function bigWorld(seed: number) {
    const rnd = mulberry32(seed);
    const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
    const uid = () => `${hex(Math.floor(rnd() * 0xffffffff), 8)}-${hex(Math.floor(rnd() * 0xffff), 4)}-4${hex(Math.floor(rnd() * 0xfff), 3)}-8${hex(Math.floor(rnd() * 0xfff), 3)}-${hex(Math.floor(rnd() * 0xffffffff), 8)}${hex(Math.floor(rnd() * 0xffff), 4)}`;
    const ranksFirst = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].sort(() => rnd() - 0.5);
    const users: MUser[] = [];
    const mains: MUser[] = [];
    for (let i = 0; i < 44; i++) {
      const rank = i < 10 ? ranksFirst[i] : 1 + Math.floor(rnd() * 10);
      const ref = i === 0 ? null : rnd() < 0.1 && users.length > 0 ? pick(users).id : pick(mains).id;
      const u: MUser = { id: uid(), rank, status: i % 15 === 7 ? 'LOCKED' : 'ACTIVE', ref, sub: false };
      users.push(u);
      mains.push(u);
      if (i % 5 === 4) { // a sub-account of a random existing account (sub-of-sub possible)
        users.push({ id: uid(), rank: 0, status: 'ACTIVE', ref: pick(users).id, sub: true });
        users[users.length - 1].ref = (rnd() < 0.7 ? pick(mains) : pick(users.slice(0, -1))).id;
      }
    }
    const orders: MOrder[] = [];
    const Q3_START = Date.parse('2026-06-30T16:00:00.000Z');
    const Q3_END = Date.parse('2026-09-30T16:00:00.000Z');
    const edges = [
      '2026-06-30T15:59:59.999Z', '2026-06-30T16:00:00.000Z', '2026-07-31T15:59:59.999Z', '2026-07-31T16:00:00.000Z',
      '2026-08-31T15:59:59.999Z', '2026-08-31T16:00:00.000Z', '2026-09-30T15:59:59.999Z', '2026-09-30T16:00:00.000Z',
    ];
    const curs = ['USD', 'VND', 'MYR', 'SGD'];
    for (let i = 0; i < 200; i++) {
      const buyer = rnd() < 0.2 ? pick(users.filter((u) => u.sub)).id : pick(users).id;
      const sub = `${200 + Math.floor(rnd() * 29800)}.00`; // whole TWD: the oracle is then exact to the cent
      const ship = pick(['0.00', '60.00', '100.00', '150.00']);
      const roll = rnd();
      let at: string | null;
      let status = 'DELIVERED';
      if (i < edges.length) at = edges[i];
      else if (roll < 0.05) { at = null; status = pick(['DELIVERED', 'CANCELLED']); }
      else if (roll < 0.12) { at = new Date(rnd() < 0.5 ? Date.parse('2026-05-01T00:00:00Z') + rnd() * 5e9 : Q3_END + rnd() * 3e9).toISOString(); }
      else if (roll < 0.19) { at = rnd() < 0.5 ? null : new Date(Q3_START + rnd() * (Q3_END - Q3_START)).toISOString(); status = 'REFUNDED'; }
      else at = new Date(Q3_START + Math.floor(rnd() * (Q3_END - Q3_START))).toISOString();
      const disp = rnd() < 0.5 ? { cur: pick(curs), rate: (rnd() * 800).toFixed(4), total: (rnd() * 1e6).toFixed(2) } : undefined;
      orders.push(mkOrder(1000 + i, buyer, sub, ship, at, status, disp));
    }
    return { users, orders };
  }

  it('LARGE (seed 20261123): 54 accounts, 200 orders, 3 months TEAM + Q3 GLOBAL equal the oracle to the cent; wallets; idempotent', async () => {
    const { users, orders } = bigWorld(20261123);
    expect(users.length).toBeGreaterThanOrEqual(50);
    expect(new Set(users.filter((u) => !u.sub).map((u) => u.rank)).size).toBe(10); // ranks 1..10 all present
    expect(users.some((u) => u.sub)).toBe(true);
    await insertWorld(users, orders);

    const exp: ExpRow[] = [];
    for (const m of ['2026-07', '2026-08', '2026-09']) {
      const rows = oracleTeam(users, orders, m);
      exp.push(...rows);
      expect((await monthly.runForMonth(m)).status).toBe('COMPLETED');
    }
    const teamRows = exp.length;
    expect(teamRows).toBeGreaterThan(100); // dataset really exercises many differential lines
    await verifyAgainst(exp, 'large TEAM');
    // idempotency of TEAM (ranks unchanged): plain re-run is skipped, forced re-run (batch FAILED) adds nothing
    const teamBefore = await snapshotRows();
    for (const m of ['2026-07', '2026-08', '2026-09']) await monthly.runForMonth(m);
    await ds.query(`UPDATE settlement_batches SET status = 'FAILED'`);
    for (const m of ['2026-07', '2026-08', '2026-09']) await monthly.runForMonth(m);
    expect(await snapshotRows()).toEqual(teamBefore);

    // ranks freeze at quarter end, then ranks/status move before the admin runs the quarter
    await quarterly.ensureRankSnapshot('2026Q3');
    const snap = users.map((u) => ({ ...u }));
    const movers = users.filter((u) => !u.sub).slice(10, 22);
    for (const [i, u] of movers.entries()) {
      if (i % 3 === 0) await ds.query(`UPDATE users SET mlm_rank = $2 WHERE id = $1`, [u.id, 10]);
      else if (i % 3 === 1) await ds.query(`UPDATE users SET mlm_rank = $2 WHERE id = $1`, [u.id, 1]);
      else await ds.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [u.id]);
    }
    const g = oracleGlobal(snap, orders, '2026Q3');
    expect(g.gmv).toBeGreaterThan(0n);
    expect(g.rows.length).toBeGreaterThan(20);
    exp.push(...g.rows);
    expect((await runQuarter('2026Q3')).status).toBe('COMPLETED');

    const res = await verifyAgainst(exp, 'large');
    await verifySettlements('2026Q3', g);
    expect(res.ledger).toBe(exp.length);
    expect(res.txs).toBe(exp.filter((e) => e.twd > 0n).length);

    // no money outside the oracle: every wallet that is not an oracle beneficiary is 0
    const bens = new Set(exp.map((e) => e.ben));
    const stray = await ds.query(`SELECT user_id FROM wallets WHERE available_balance <> 0`);
    expect(stray.every((w: { user_id: string }) => bens.has(w.user_id))).toBe(true);

    // idempotency of GLOBAL on the big data (ranks have moved since the freeze, the frozen snapshot decides)
    const before = await snapshotRows();
    expect((await runQuarter('2026Q3')).status).toBe('SKIPPED_ALREADY_COMPLETED');
    await ds.query(`UPDATE settlement_batches SET status = 'FAILED' WHERE policy_key LIKE 'quarterly%'`);
    await ds.query(`DELETE FROM global_fund_settlements`);
    await runQuarter('2026Q3');
    expect(await snapshotRows()).toEqual(before);
    await verifyAgainst(exp, 'large after re-run');
  });
});
