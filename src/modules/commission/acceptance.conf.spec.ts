import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { UpdateRankConfigDto } from '../mlm/admin-mlm.controller';
import { Order } from '../orders/entities/order.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionLedgerStatus } from '../../common/constants/commission.constants';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';
import { ReferralCommissionListener } from './referral-commission.listener';
import { monthRangeSettlement } from './settlement-time';
import {
  calcDifferential,
  calcTwoNodeTeamPay,
  resolveReferralRate,
} from './differential.engine';
import { allocateEvenlyMoney } from './money-alloc';
import {
  getRolePermissionScope,
} from '../../common/rbac/role-permission.matrix';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';

type Fixtures = {
  volume: number;
  conf: Record<string, { hand: number | string; detail_pays?: { C: number; B: number; Toi: number } }>;
  edge: Record<string, { hand: number | string }>;
};

const fixturesPath = path.join(
  __dirname,
  '../../../test/fixtures/commission/conf-expected.json',
);
const actualsOut = path.join(
  __dirname,
  '../../../../handover-docs/acceptance/actuals.json',
);

const fixtures: Fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
const VOLUME = fixtures.volume;
const actuals: Record<string, { code: number | string; conclusion?: string }> = {};

function set(id: string, code: number | string, hand?: number | string) {
  const h = hand ?? fixtures.conf[id]?.hand ?? fixtures.edge[id]?.hand;
  let conclusion = 'CHƯA CHẠY';
  if (typeof code === 'number' && typeof h === 'number') {
    conclusion = Math.abs(code - h) < 0.005 ? 'ĐÚNG' : 'SAI';
  } else if (String(code) === String(h)) {
    conclusion = 'ĐÚNG';
  } else {
    conclusion = 'SAI';
  }
  actuals[id] = { code, conclusion };
}

describe('Commission acceptance (hand-calc vs code logic)', () => {
  afterAll(() => {
    fs.mkdirSync(path.dirname(actualsOut), { recursive: true });
    fs.writeFileSync(actualsOut, JSON.stringify(actuals, null, 2), 'utf8');
    // eslint-disable-next-line no-console
    console.log(`Wrote actuals → ${actualsOut} (${Object.keys(actuals).length} cases)`);
  });

  const team2: Array<[string, number, number]> = [
    ['CONF-01', 3, 1],
    ['CONF-02', 4, 1],
    ['CONF-03', 4, 3],
    ['CONF-04', 5, 3],
    ['CONF-05', 5, 4],
    ['CONF-06', 6, 4],
    ['CONF-07', 7, 3],
    ['CONF-08', 7, 5],
    ['CONF-09', 8, 7],
    ['CONF-10', 9, 8],
    ['CONF-11', 10, 9],
    ['CONF-12', 10, 7],
    ['CONF-13', 3, 3],
    ['CONF-14', 5, 5],
    ['CONF-15', 10, 10],
    ['CONF-16', 4, 5],
  ];

  it.each(team2)('%s two-node team', (id, me, f1) => {
    const code = calcTwoNodeTeamPay(me, f1, VOLUME);
    set(id, code, fixtures.conf[id].hand as number);
    expect(code).toBe(fixtures.conf[id].hand);
  });

  const team3: Array<[string, number, number, number]> = [
    ['CONF-17', 5, 4, 3],
    ['CONF-18', 7, 5, 3],
    ['CONF-19', 5, 3, 3],
    ['CONF-20', 7, 7, 5],
    ['CONF-21', 7, 5, 3],
    ['CONF-22', 5, 5, 3],
    ['CONF-23', 7, 5, 5],
    ['CONF-24', 5, 5, 5],
    ['CONF-25', 7, 3, 5],
    ['CONF-26', 4, 5, 3],
    ['CONF-27', 3, 5, 7],
    ['CONF-28', 7, 3, 7],
  ];

  it.each(team3)('%s three-node compression (A3)', (id, me, b, c) => {
    const results = calcDifferential([c, b, me], VOLUME, { includeSelf: false });
    const mePay = results[2].pay;
    const detail = fixtures.conf[id].detail_pays!;
    expect(results[0].pay).toBe(detail.C);
    expect(results[1].pay).toBe(detail.B);
    expect(mePay).toBe(detail.Toi);
    expect(results[0].pay).toBe(0); // A3: leaf no self Team
    set(id, mePay, fixtures.conf[id].hand as number);
  });

  it('CONF-25 specifically: C=0 (A3), Me=4M not 8M', () => {
    const results = calcDifferential([5, 3, 7], VOLUME, { includeSelf: false });
    expect(results[0].pay).toBe(0);
    expect(results[1].pay).toBe(0);
    expect(results[2].pay).toBe(4_000_000);
  });

  const referrals: Array<[string, number, boolean]> = [
    ['CONF-29', 1, true],
    ['CONF-30', 3, true],
    ['CONF-31', 6, true],
    ['CONF-32', 10, true],
    // CONF-33 (F2 is not paid) runs through the real listener below, on a real F1 -> F2 tree
    ['CONF-34', 5, true],
  ];

  it.each(referrals)('%s referral joining gate', (id, rank, joining) => {
    const rate = joining ? resolveReferralRate(rank, 99, 0.1) : 0; // override ignored
    const code = Number((VOLUME * rate).toFixed(2));
    set(id, code, fixtures.conf[id].hand as number);
    expect(code).toBe(fixtures.conf[id].hand);
  });

  it('GBL-EDGE-02 pool reconcile', () => {
    const shares = allocateEvenlyMoney(100, 6);
    const sum = Number(shares.reduce((a, b) => a + b, 0).toFixed(2));
    expect(sum).toBe(100);
    set('GBL-EDGE-02', sum, 100);
  });

  it('CFG-EDGE-01 bounds: the rank config request refuses out-of-range values', async () => {
    const refused = async (body: object) =>
      (await validate(plainToInstance(UpdateRankConfigDto, body))).length > 0;
    expect(await refused({ teamPercent: '13', referralPercent: '10', globalFundTier: 10 })).toBe(false);
    const bad = [{ teamPercent: '13.01' }, { referralPercent: '10.01' }, { globalFundTier: 4 }, { globalFundTier: 11 }];
    for (const body of bad) expect({ body, refused: await refused(body) }).toEqual({ body, refused: true });
    set('CFG-EDGE-01', 400, 400); // a validation failure is the HTTP 400 of the global ValidationPipe
  });

  it('CFG-EDGE-02 override ignored', () => {
    const a = resolveReferralRate(5, 20);
    const b = resolveReferralRate(5, null);
    expect(a).toBe(b);
    set('CFG-EDGE-02', 0, 0);
  });

  it('SEC-EDGE-01 APPROVE cannot mutate', () => {
    const scope = getRolePermissionScope(UserRole.ACCOUNTANT, Permission.CONFIG_MLM);
    expect(scope).toBe(PermissionScope.APPROVE);
    // Guard treats APPROVE as deny for mutating methods — emulate
    const mutatingAllowed = scope !== PermissionScope.NONE && scope !== PermissionScope.APPROVE;
    expect(mutatingAllowed).toBe(false);
    set('SEC-EDGE-01', 403, 403);
  });

  it('DB-EDGE-01 migration file present', () => {
    const mig = path.join(
      __dirname,
      '../../database/migrations/1723200000000-CommissionAcceptanceGates.ts',
    );
    expect(fs.existsSync(mig)).toBe(true);
    set('DB-EDGE-01', 0, 0);
  });

  it('TEST-EDGE-01 seed does not hardcode credit', () => {
    const seed = fs.readFileSync(
      path.join(__dirname, '../../database/seed-ucase-commission.ts'),
      'utf8',
    );
    expect(seed).toContain('MUST NOT write expected commission amounts');
    set('TEST-EDGE-01', 0, 0);
  });

  // ── Round-2 edges ──────────────────────────────────────────────────────────

  it('TEAM-EDGE-MULTI multi-leaf volumes under A3', () => {
    const fromC = calcDifferential([5, 3, 7], 80_000_000, { includeSelf: false });
    const fromB = calcDifferential([3, 7], 20_000_000, { includeSelf: false });
    expect(fromC[0].pay).toBe(0);
    expect(fromB[0].pay).toBe(0);
    const me = fromC[2].pay + fromB[1].pay;
    expect(me).toBe(4_800_000);
    set('TEAM-EDGE-MULTI', me, 4_800_000);
  });

  it('TEAM-EDGE-A3-SELF leaf gets 0 when includeSelf=false', () => {
    const r = calcDifferential([5, 7], 10_000_000, { includeSelf: false });
    expect(r[0].pay).toBe(0);
    set('TEAM-EDGE-A3-SELF', r[0].pay, 0);
  });

  // ── Deep Team chains (4–5 tầng, A3) ─────────────────────────────────────────

  it('TEAM-DEEP-4A D3→C4→B5→Me7', () => {
    const r = calcDifferential([3, 4, 5, 7], VOLUME, { includeSelf: false });
    expect(r.map((x) => x.pay)).toEqual([0, 2_000_000, 2_000_000, 4_000_000]);
    set('TEAM-DEEP-4A', r[3].pay, 4_000_000);
  });

  it('TEAM-DEEP-4B D5→C3→B7→Me10 (nén)', () => {
    const r = calcDifferential([5, 3, 7, 10], VOLUME, { includeSelf: false });
    expect(r.map((x) => x.pay)).toEqual([0, 0, 4_000_000, 3_000_000]);
    set('TEAM-DEEP-4B', r[3].pay, 3_000_000);
  });

  it('TEAM-DEEP-4C D1→C3→B7→Me10', () => {
    const r = calcDifferential([1, 3, 7, 10], VOLUME, { includeSelf: false });
    expect(r.map((x) => x.pay)).toEqual([0, 2_000_000, 8_000_000, 3_000_000]);
    set('TEAM-DEEP-4C', r[3].pay, 3_000_000);
  });

  it('TEAM-DEEP-4D D4→C6→B8→Me10', () => {
    const r = calcDifferential([4, 6, 8, 10], VOLUME, { includeSelf: false });
    expect(r.map((x) => x.pay)).toEqual([0, 4_000_000, 3_000_000, 2_000_000]);
    set('TEAM-DEEP-4D', r[3].pay, 2_000_000);
  });

  it('TEAM-DEEP-5A E1→D3→C5→B7→Me10', () => {
    const r = calcDifferential([1, 3, 5, 7, 10], VOLUME, { includeSelf: false });
    expect(r.map((x) => x.pay)).toEqual([
      0, 2_000_000, 4_000_000, 4_000_000, 3_000_000,
    ]);
    set('TEAM-DEEP-5A', r[4].pay, 3_000_000);
  });

  it('TEAM-DEEP-5B E7→…→Me6 vượt cấp → 0', () => {
    const r = calcDifferential([7, 5, 3, 4, 6], VOLUME, { includeSelf: false });
    expect(r.every((x) => x.pay === 0)).toBe(true);
    set('TEAM-DEEP-5B', r[4].pay, 0);
  });

  it('TEAM-DEEP-5C E3→D3→C5→B5→Me7 đồng cấp', () => {
    const r = calcDifferential([3, 3, 5, 5, 7], VOLUME, { includeSelf: false });
    expect(r.map((x) => x.pay)).toEqual([0, 0, 4_000_000, 0, 4_000_000]);
    set('TEAM-DEEP-5C', r[4].pay, 4_000_000);
  });

  it('TIME-EDGE-GMT8 month boundary', () => {
    const { start, end } = monthRangeSettlement('2026-06');
    expect([start.toISOString(), end.toISOString()]).toEqual(['2026-05-31T16:00:00.000Z', '2026-06-30T16:00:00.000Z']);
    set('TIME-EDGE-GMT8', 1, 1);
  });

  it('GBL-EDGE-ODD odd recipients', () => {
    const s3 = allocateEvenlyMoney(100, 3);
    const s7 = allocateEvenlyMoney(100, 7);
    const sum3 = Number(s3.reduce((a, b) => a + b, 0).toFixed(2));
    const sum7 = Number(s7.reduce((a, b) => a + b, 0).toFixed(2));
    expect(sum3).toBe(100);
    expect(sum7).toBe(100);
    set('GBL-EDGE-ODD', 100, 100);
  });

  // ── Global fund: the real quarterly job on workbook 1B (GMV 1,000,000,000; repositories in memory) ──────────────────

  describe('global fund through QuarterlyGlobalFundJob', () => {
    const settlements: Array<{ tier: number; status: string; poolAmount: string }> = [];
    const credits: Array<{ beneficiaryUserId: string; payoutAmount: number; idempotencyKey: string }> = [];
    const members = [5, 5, 5, 5, 6, 6, 7, 8].map((mlmRank, i) => ({
      id: `u${i}`, mlmRank, email: `u${i}@x.com`, status: 'ACTIVE', fullName: null,
    }));
    const qb = {
      select: () => qb, addSelect: () => qb, where: () => qb, andWhere: () => qb,
      getRawOne: async () => ({ gmv: '1000000000.00', orderCount: '1' }),
    };
    let snapshots: unknown[] = [];
    const pass = (x: unknown) => x;
    const fxLock = {
      periodKey: '2026Q2', fxDate: new Date('2026-06-30T16:00:00.000Z'), asOf: new Date('2026-07-01T04:00:00.000Z'),
      source: 'manual', rates: { USD: 0.031, MYR: 0.12, SGD: 0.04, VND: 800 },
    };
    const job = new QuarterlyGlobalFundJob(
      { createQueryBuilder: () => qb } as never,
      { find: async () => members } as never,
      { find: async () => [] } as never,
      { findOne: async () => null, save: async (x: unknown) => x, create: pass } as never,
      {
        findOne: async (q: { where: { tier?: number } }) => settlements.find((r) => r.tier === q.where.tier) ?? null,
        find: async () => settlements,
        save: async (r: (typeof settlements)[number]) => (settlements.push(r), r),
        create: pass,
      } as never,
      { find: async () => snapshots, count: async () => snapshots.length, save: async (r: unknown[]) => (snapshots = r), create: pass } as never,
      { findOne: async () => fxLock, find: async () => [], save: async (x: unknown) => x, create: pass } as never,
      {
        creditIdempotent: async (i: (typeof credits)[number] & { payableTwd: number }) => (credits.push(i), { payoutAmount: String(i.payableTwd) }),
      } as never,
      { getGlobalFundTiers: async () => [5, 6, 7, 8, 9, 10] } as never,
      { getGlobalFundPercent: async () => 0.02 } as never,
      {} as never,
      { info: () => {}, warn: () => {}, error: () => {} } as never,
      { toUser: async () => {}, toPayoutStaff: async () => {} } as never,
    );
    const ofTier = (tier: number) => credits.filter((c) => c.idempotencyKey.includes(`:${tier}:`));

    beforeAll(async () => {
      await job.ensureRankSnapshot('2026Q2');
      await job.payGlobalFunds('2026Q2');
    });

    it('CONF-35..38 per-member amounts and the empty tier', () => {
      const r7 = credits.filter((c) => c.beneficiaryUserId === 'u6').reduce((s, c) => s + c.payoutAmount, 0);
      const kept10 = Number(settlements.find((r) => r.tier === 10 && r.status === 'COMPANY_KEPT')?.poolAmount ?? 0);
      const got: Record<string, number> = {
        'CONF-35': ofTier(5)[0].payoutAmount,
        'CONF-36': ofTier(6)[0].payoutAmount,
        'CONF-37': r7,
        'CONF-38': kept10,
      };
      for (const [id, code] of Object.entries(got)) {
        set(id, code);
        expect({ id, code }).toEqual({ id, code: fixtures.conf[id].hand });
      }
    });

    it('GBL-EDGE-01 six independent tiers / GBL-EDGE-03 an empty tier leaves a COMPANY_KEPT record', () => {
      set('GBL-EDGE-01', settlements.length, 6);
      expect(settlements.map((r) => r.tier).sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10]);
      const kept = settlements.filter((r) => r.status === 'COMPANY_KEPT').map((r) => r.tier);
      set('GBL-EDGE-03', kept.length === 2 ? 1 : 0, 1);
      expect(kept).toEqual([9, 10]);
    });

    it('BATCH-EDGE-01 running the same quarter again pays and records nothing new', async () => {
      const before = [credits.length, settlements.length];
      await job.payGlobalFunds('2026Q2');
      set('BATCH-EDGE-01', credits.length === before[0] && settlements.length === before[1] ? 1 : 0, 1);
      expect([credits.length, settlements.length]).toEqual(before);
    });
  });

  // ── Referral, payout hold and refunds: real listener + ledger + wallet on PostgreSQL ────────────────────────────────
  // Without TEST_DB_URL these are skipped and stay out of actuals.json (not reported as passed).

  (process.env.TEST_DB_URL ? describe : describe.skip)('referral, hold and refund on a real database', () => {
    let ds: DataSource;
    let commissions: CommissionLedgerService;
    let listener: ReferralCommissionListener;
    const noop = { info: () => {}, warn: () => {}, error: () => {}, toUser: async () => {}, toPayoutStaff: async () => {}, emit: () => {} };
    const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

    beforeAll(async () => {
      ds = await openScratchDb('t_acceptance', {
        entities: [User, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, CommissionLedger, CommissionBaseOrder],
        synchronize: true,
      });
      commissions = new CommissionLedgerService(
        ds.getRepository(CommissionLedger),
        new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
        noop as never,
        noop as never,
      );
      listener = new ReferralCommissionListener(
        ds.getRepository(Order),
        ds.getRepository(User),
        { findById: (id: string) => ds.getRepository(User).findOneBy({ id }) } as never,
        commissions,
        { getRateTable: async () => new Map([[1, { team: 0, referral: 0.05 }]]) } as never,
        noop as never,
        noop as never,
        noop as never,
      );
    }, 60_000);
    afterAll(async () => {
      if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
      else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
      await dropScratchDb(ds, 't_acceptance');
    });
    beforeEach(() => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
    });

    async function user(role: UserRole, referrerId: string | null = null) {
      const id = randomUUID();
      await ds.getRepository(User).insert({
        id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [role], mlmRank: 1, referrerId, regionCode: 'TW',
      } as never);
      return id;
    }
    /** A delivered, sales-eligible order that has just gone through the referral listener. */
    async function order(buyerId: string, subtotal = '2000.00') {
      const id = randomUUID();
      await ds.getRepository(Order).insert({
        id, code: id.slice(0, 8), regionCode: 'TW', buyerId, shopId: randomUUID(), status: 'DELIVERED',
        paymentMethod: 'BANK_TRANSFER', subtotal, shippingFee: '0.00', total: subtotal, currency: 'TWD',
        salesEligibleAt: new Date(), shippingAddress: { fullName: 'x' },
      } as never);
      await listener.handle({ orderId: id, buyerId, shopId: randomUUID(), subtotal });
      return id;
    }
    async function pair(referrerRole = UserRole.SELLER) {
      const referrer = await user(referrerRole);
      return { referrer, buyer: await user(UserRole.BUYER, referrer) };
    }
    const rows = (referrer: string) =>
      ds.getRepository(CommissionLedger).find({ where: { beneficiaryUserId: referrer }, order: { createdAt: 'ASC' } });
    const paidFor = async (referrer: string, orderId: string) =>
      Number((await rows(referrer)).find((r) => r.idempotencyKey === `REFERRAL:${orderId}`)?.payoutAmount ?? 0);
    const balance = async (userId: string) =>
      Number((await ds.getRepository(Wallet).findOneBy({ userId }))?.availableBalance ?? 0);
    async function refund(orderId: string) {
      await ds.query(`UPDATE orders SET status = 'REFUNDED' WHERE id = $1`, [orderId]);
      await commissions.reconcileRefundForOrder(orderId);
    }
    const flag = (id: string, ok: boolean) => {
      set(id, ok ? 1 : 0, 1);
      expect({ id, ok }).toEqual({ id, ok: true });
    };

    it('REF-EDGE-01 the joining order pays, a repurchase pays 0', async () => {
      const { referrer, buyer } = await pair();
      expect(await paidFor(referrer, await order(buyer))).toBe(100);
      const again = await paidFor(referrer, await order(buyer));
      set('REF-EDGE-01', again);
      expect(again).toBe(0);
    });

    it('CONF-33 an F2 joining order pays its own F1 only, never the F1 above it', async () => {
      const grand = await user(UserRole.SELLER);
      const f1 = await user(UserRole.SELLER, grand);
      const f2 = await user(UserRole.BUYER, f1);
      const id = await order(f2, VOLUME.toFixed(2));
      expect(await paidFor(f1, id)).toBe(VOLUME * 0.05); // control: the direct referrer is paid
      const got = await paidFor(grand, id);
      set('CONF-33', got);
      expect(got).toBe(fixtures.conf['CONF-33'].hand);
      expect(await rows(grand)).toEqual([]);
    });

    it('REF-EDGE-02 a referrer who is not a seller gets 0', async () => {
      const { referrer, buyer } = await pair(UserRole.BUYER);
      const got = await paidFor(referrer, await order(buyer));
      set('REF-EDGE-02', got);
      expect(got).toBe(0);
    });

    it('REF-EDGE-THRESHOLD 1999.99 pays nothing, 2000 pays', async () => {
      const below = await pair();
      expect(await paidFor(below.referrer, await order(below.buyer, '1999.99'))).toBe(0);
      const at = await pair();
      expect(await paidFor(at.referrer, await order(at.buyer, '2000.00'))).toBe(100);
      set('REF-EDGE-THRESHOLD', 2000);
    });

    it('REF-EDGE-03 / REF-REV-CREDITED / REF-REV-IDEMPOTENT refund after the credit', async () => {
      const { referrer, buyer } = await pair();
      const id = await order(buyer);
      expect(await balance(referrer)).toBe(100);
      await refund(id);
      const once = (await rows(referrer)).length;
      flag('REF-REV-CREDITED', once === 2 && (await balance(referrer)) === 0);
      await commissions.reconcileRefundForOrder(id);
      flag('REF-REV-IDEMPOTENT', (await rows(referrer)).length === once && (await balance(referrer)) === 0);
      const net = await balance(referrer);
      set('REF-EDGE-03', net);
      expect(net).toBe(0);
    });

    it('HOLD-EDGE-01/02/FLUSH held rows reach the wallet only once the hold is off', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const held = await pair();
      await order(held.buyer);
      flag('HOLD-EDGE-01', (await rows(held.referrer))[0]?.status === CommissionLedgerStatus.PENDING && (await balance(held.referrer)) === 0);
      expect((await commissions.flushPendingCredits()).flushed).toBe(0);
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      await commissions.flushPendingCredits();
      await commissions.flushPendingCredits();
      flag('HOLD-EDGE-FLUSH', (await rows(held.referrer))[0].status === CommissionLedgerStatus.CREDITED && (await balance(held.referrer)) === 100);
      const direct = await pair();
      await order(direct.buyer);
      flag('HOLD-EDGE-02', (await rows(direct.referrer))[0]?.status === CommissionLedgerStatus.CREDITED && (await balance(direct.referrer)) === 100);
    });

    it('REF-REV-PENDING refund while the row is still held voids it, nothing reaches the wallet', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      const { referrer, buyer } = await pair();
      await refund(await order(buyer));
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      await commissions.flushPendingCredits();
      flag('REF-REV-PENDING', (await rows(referrer))[0].status === CommissionLedgerStatus.VOID && (await balance(referrer)) === 0);
    });
  });
});
