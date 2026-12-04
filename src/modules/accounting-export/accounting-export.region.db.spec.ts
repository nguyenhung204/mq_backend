import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../database/migrations/1724810000000-CountryRegions';
import { RefundCases1724800000000 } from '../../database/migrations/1724800000000-RefundCases';
import { CommissionLedgerService } from '../commission/commission-ledger.service';
import { CommissionBaseOrder } from '../commission/entities/commission-base-order.entity';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { QuarterlyRankSnapshot } from '../commission/entities/quarterly-rank-snapshot.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { RefundCaseEvent } from '../orders/refund-cases/entities/refund-case-event.entity';
import { RefundCase } from '../orders/refund-cases/entities/refund-case.entity';
import { RefundCaseRecorder } from '../orders/refund-cases/refund-case.recorder';
import { parseRefundCaseFilter } from '../orders/refund-cases/refund-case-query';
import { Region } from '../regions/entities/region.entity';
import { Shop } from '../shops/entities/shop.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { AccountingExportService, ExportPlan } from './accounting-export.service';
import { InMemoryExportLimiter } from './export-limiter';

function prng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const cents = (s: string): bigint => {
  const [w, f = ''] = s.replace('-', '').split('.'); // MQ-07: whole values are written without ".00"
  const c = BigInt(w || '0') * 100n + BigInt(f.padEnd(2, '0'));
  return s.startsWith('-') ? -c : c;
};
const REGIONS = ['TW', 'VN', 'MY', 'SG'] as const;

/**
 * C3a INV-G12 (real Postgres, the real C1 commission flow and the C2 refund cases): the region column and the `region`
 * filter of the three exports. The filtered exports partition the unfiltered one (no row lost, none twice), totals
 * and the summary agree, and the region of a row is the region of the order behind it (empty when there is none).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('accounting export region column and filter (C3a, real DB)', () => {
  jest.setTimeout(240000);
  let ds: DataSource;
  let ledger: CommissionLedgerService;
  let exp: AccountingExportService;
  let recorder: RefundCaseRecorder;
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const NOW = new Date('2026-11-20T04:00:00.000Z');
  const RANGE = { from: new Date('2000-01-01'), to: new Date('2100-01-01') };
  const ACC = { id: randomUUID() } as never;
  const SHOP = randomUUID();
  const OWNER = randomUUID();
  const BUYER = randomUUID();

  beforeAll(async () => {
    ds = await openScratchDb('t_acct_region', {
      entities: [
        CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet,
        WalletTransaction, User, Shop, RefundCase, RefundCaseEvent, Region, QuarterlyRankSnapshot,
      ],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
    await qr.query('DROP TABLE IF EXISTS "refund_cases"');
    await new RefundCases1724800000000().up(qr);
    await new CountryRegions1724810000000().up(qr);
    await qr.release();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,'b@example.com','x','Buyer','BUYER'), ($2,'o@example.com','x','Owner','SELLER')`,
      [BUYER, OWNER],
    );
    await ds.query(
      `INSERT INTO shops (id, owner_id, name, tax_id, country_code, document_url) VALUES ($1,$2,'Shop','55555555','TW','u')`,
      [SHOP, OWNER],
    );
    ledger = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      { toUser: jest.fn(), toPayoutStaff: jest.fn() } as never,
      audit as never,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.031 } }) } as never,
      { getPointUsdValue: async () => 0.99999 } as never,
    );
    exp = new AccountingExportService(ds, audit as never, { get: async () => null } as never, new InMemoryExportLimiter());
    exp.now = () => NOW;
    exp.pageSize = 5;
    recorder = new RefundCaseRecorder(audit as never, { toShopOwner: jest.fn(), toUser: jest.fn(), dispatch: jest.fn() } as never);
    recorder.now = () => NOW;
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_acct_region');
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await ds.query(
      'TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE',
    );
  });

  // ───────────── helpers ─────────────
  const mkOrder = async (region: string, total = '1000.00', status = 'DELIVERED') => {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: region, id, code: `O${id.slice(0, 8)}`, buyerId: BUYER, shopId: SHOP, status,
      subtotal: total, shippingFee: '0.00', total, currency: 'TWD', paymentMethod: 'OFF_PLATFORM',
      shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
    return id;
  };
  const credit = (user: string, order: string, amount: number) =>
    ledger.creditIdempotent({
      type: 'REFERRAL' as never, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: amount,
      baseAmount: 1000, ratePercent: 10, idempotencyKey: `R:${order}:${user}`, sourceOrderId: order,
    });
  const refund = async (orderId: string, amount: string) => {
    await ds.getRepository(RmaRequest).insert({
      id: randomUUID(), orderId, buyerId: randomUUID(), shopId: randomUUID(), status: 'COMPLETED', reason: 'r',
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: amount,
    } as never);
    await ledger.reconcileRefundForOrder(orderId);
  };
  const adminAdjust = (user: string, amount: string, refType: string | null = 'admin_adjust') =>
    ds.query(
      `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, ref_type, ref_id)
       VALUES ($1, $2, 'IN', 'ADMIN_ADJUST', $3, $3, 0, $4, $5)`,
      [randomUUID(), user, amount, refType, refType === 'payout_request' ? randomUUID() : null],
    );
  const cancelCase = async (region: string, total: string) => {
    const id = await mkOrder(region, total, 'CANCELLED');
    const order = await ds.getRepository(Order).findOneByOrFail({ id });
    await ds.transaction((m) => recorder.ensureForCancel(m, order, randomUUID(), randomUUID()));
    return id;
  };

  async function run(plan: ExportPlan) {
    const { chunks } = await exp.open(plan, ACC);
    let text = '';
    for await (const c of chunks) text += c;
    const lines = text.slice(1).trimEnd().split('\r\n').map((l) => l.split(','));
    const h = lines[0];
    const col = (r: string[], n: string) => r[h.indexOf(n)];
    const all = lines.slice(1);
    return {
      h,
      col,
      data: all.filter((r) => !r[0].startsWith('TOTAL')),
      totals: all.filter((r) => r[0].startsWith('TOTAL')),
    };
  }
  const plans = {
    commission: (region?: string) => exp.commissionLedgerPlan(RANGE, region ? { region } : {}),
    wallet: (region?: string) => exp.walletTransactionsPlan(RANGE, region ? { region } : {}),
    refund: (region?: string) =>
      exp.refundCasesPlan(parseRefundCaseFilter({ ...(region ? { region } : {}) }) ),
  };

  /** A world with credits, partial and full refunds across the four regions, plus rows with no order behind them. */
  async function seedWorld(seed: number) {
    const rnd = prng(seed);
    const orderRegion = new Map<string, string>();
    const beneficiaries = [randomUUID(), randomUUID(), randomUUID()];
    for (let i = 0; i < 14; i += 1) {
      const region = REGIONS[Math.floor(rnd() * 4)];
      const o = await mkOrder(region);
      orderRegion.set(o, region);
      const user = beneficiaries[i % 3];
      await credit(user, o, 100 + Math.floor(rnd() * 80));
      if (rnd() < 0.5) await refund(o, `${100 + Math.floor(rnd() * 300)}.00`);
      if (rnd() < 0.2) await refund(o, '1000.00'); // the rest, or an over refund: whatever the C1 flow makes of it
    }
    for (const u of beneficiaries) {
      await adminAdjust(u, '25.00');
      await adminAdjust(u, '7.00', 'payout_request');
      await adminAdjust(u, '3.00', null);
    }
    for (const r of REGIONS) await cancelCase(r, `${50 + Math.floor(rnd() * 100)}.00`);
    await cancelCase('VN', '12.34');
    return { orderRegion };
  }

  // ───────────── tests ─────────────
  it('INV-G12 commission: filtered exports partition the unfiltered one; rows, totals and summary agree (3 seeds)', async () => {
    for (const seed of [11, 22, 33]) {
      await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
      const { orderRegion } = await seedWorld(seed);
      const full = await run(plans.commission());
      // appended after the earlier columns, which keep their position (C4 appends self_dealing after it, MQ-03 the differences)
      expect(full.h.slice(full.h.indexOf('region'))).toEqual(['region', 'self_dealing', 'formula_twd', 'diff_twd', 'diff_points']);
      const ids = (r: Awaited<ReturnType<typeof run>>) => r.data.map((x) => r.col(x, 'movement_id'));
      const seen = new Set<string>();
      let rowSum = 0;
      let net = 0n;
      for (const region of REGIONS) {
        const part = await run(plans.commission(region));
        for (const row of part.data) {
          expect(part.col(row, 'region')).toBe(region);
          // the region of a row is the region of its order (independent oracle: what this test created)
          expect(orderRegion.get(part.col(row, 'order_id'))).toBe(region);
        }
        for (const id of ids(part)) {
          expect(seen.has(id)).toBe(false); // not twice
          seen.add(id);
        }
        rowSum += part.data.length;
        const summary = await exp.summary(plans.commission(region));
        expect(summary.rowCount).toBe(part.data.length);
        net += cents((summary as unknown as { walletNet: { twd: string } }).walletNet.twd);
      }
      // every commission row belongs to an order here, so the four regions are the whole export
      expect(rowSum).toBe(full.data.length);
      expect(new Set(ids(full))).toEqual(seen); // none lost
      const fullSummary = (await exp.summary(plans.commission())) as unknown as { rowCount: number; walletNet: { twd: string } };
      expect(fullSummary.rowCount).toBe(full.data.length);
      expect(net).toBe(cents(fullSummary.walletNet.twd));
      // the TOTAL lines of the unfiltered file still equal the sum of its rows
      const colSum = (n: string) => full.data.reduce((a, r) => a + cents(full.col(r, n)), 0n);
      const netLine = full.totals.find((r) => r[0].startsWith('TOTAL WALLET NET'))!;
      expect(cents(full.col(netLine, 'wallet_twd'))).toBe(colSum('wallet_twd'));
      expect(cents(full.col(netLine, 'wallet_points'))).toBe(colSum('wallet_points'));
    }
  });

  it('INV-G12 wallet: the four regions plus the rows with no order behind them equal the unfiltered export (3 seeds)', async () => {
    for (const seed of [11, 22, 33]) {
      await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
      const { orderRegion } = await seedWorld(seed);
      const ledgerOrder = new Map<string, string>(
        (await ds.query('SELECT id, source_order_id FROM commission_ledger')).map((r: { id: string; source_order_id: string }) => [r.id, r.source_order_id]),
      );
      const raw = (await ds.query('SELECT count(*)::int AS n FROM wallet_transactions'))[0].n as number;
      const full = await run(plans.wallet());
      expect(full.data).toHaveLength(raw); // the joins multiply nothing
      expect(full.h[full.h.length - 1]).toBe('region');
      const seen = new Set<string>();
      let rows = 0;
      let net = 0n;
      for (const region of REGIONS) {
        const part = await run(plans.wallet(region));
        for (const row of part.data) {
          expect(part.col(row, 'region')).toBe(region);
          const refId = part.col(row, 'ref_id');
          const refType = part.col(row, 'ref_type');
          // ref_type commission_ledger -> the ledger row's order; commission_ledger_reverse -> the reverse row, same order
          expect(['commission_ledger', 'commission_ledger_reverse']).toContain(refType);
          const order = ledgerOrder.get(refId);
          expect(order && orderRegion.get(order)).toBe(region);
        }
        for (const r of part.data) {
          const id = part.col(r, 'tx_id');
          expect(seen.has(id)).toBe(false);
          seen.add(id);
        }
        rows += part.data.length;
        const s = (await exp.summary(plans.wallet(region))) as unknown as { rowCount: number; net: string };
        expect(s.rowCount).toBe(part.data.length);
        net += cents(s.net);
      }
      const noOrder = full.data.filter((r) => full.col(r, 'region') === '');
      expect(noOrder.length).toBeGreaterThan(0);
      for (const r of noOrder) expect(['admin_adjust', 'payout_request', '']).toContain(full.col(r, 'ref_type'));
      expect(rows + noOrder.length).toBe(full.data.length);
      for (const r of full.data) if (full.col(r, 'region') !== '') expect(seen.has(full.col(r, 'tx_id'))).toBe(true);
      const fullSummary = (await exp.summary(plans.wallet())) as unknown as { net: string };
      const noOrderNet = noOrder.reduce((a, r) => a + cents(full.col(r, 'amount_signed')), 0n);
      expect(net + noOrderNet).toBe(cents(fullSummary.net));
      // TOTAL NET line of the unfiltered file equals its rows
      const netLine = full.totals.find((r) => r[0].startsWith('TOTAL NET'))!;
      expect(cents(full.col(netLine, 'amount_signed'))).toBe(full.data.reduce((a, r) => a + cents(full.col(r, 'amount_signed')), 0n));
    }
  });

  it('INV-G12 refund cases: the region column is the order region and the four regions partition the export', async () => {
    await seedWorld(5);
    const full = await run(await plans.refund());
    expect(full.h[full.h.length - 1]).toBe('region');
    expect(full.data.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    let rows = 0;
    let counted = 0n;
    for (const region of REGIONS) {
      const part = await run(await plans.refund(region));
      for (const r of part.data) {
        expect(part.col(r, 'region')).toBe(region);
        seen.add(`${part.col(r, 'case_id')}:${part.col(r, 'event_seq')}`);
        counted += cents(part.col(r, 'amount_counted'));
      }
      rows += part.data.length;
      const s = (await exp.summary(await plans.refund(region))) as unknown as { rowCount: number };
      expect(s.rowCount).toBe(part.data.length);
    }
    expect(rows).toBe(full.data.length);
    expect(seen.size).toBe(full.data.length);
    expect(counted).toBe(full.data.reduce((a, r) => a + cents(full.col(r, 'amount_counted')), 0n));
    // the VN filter returns exactly the two VN cancellations (one per case event 1)
    const vn = await run(await plans.refund('VN'));
    expect(new Set(vn.data.map((r) => vn.col(r, 'case_id'))).size).toBe(2);
  });

  it('a region with no rows gives an empty file with zero TOTAL lines, not an error; unfiltered is unchanged by the new column', async () => {
    const o = await mkOrder('TW');
    await credit(randomUUID(), o, 100);
    const sg = await run(plans.commission('SG'));
    expect(sg.data).toEqual([]);
    const s = (await exp.summary(plans.commission('SG'))) as unknown as { rowCount: number };
    expect(s.rowCount).toBe(0);
    const tw = await run(plans.commission('TW'));
    expect(tw.data).toHaveLength(1);
    expect((await run(plans.commission())).data).toHaveLength(1);
  });

  it('filters combine with the other filters (type, beneficiary, reason, user) and stay in the audited filters', async () => {
    const u1 = randomUUID();
    const u2 = randomUUID();
    const a = await mkOrder('VN');
    const b = await mkOrder('VN');
    await credit(u1, a, 100);
    await credit(u2, b, 100);
    const only = await run(exp.commissionLedgerPlan(RANGE, { region: 'VN', beneficiaryId: u1 }));
    expect(only.data).toHaveLength(1);
    expect(only.col(only.data[0], 'beneficiary_id')).toBe(u1);
    expect(exp.commissionLedgerPlan(RANGE, { region: 'VN' }).filters).toMatchObject({ region: 'VN' });
    expect(exp.walletTransactionsPlan(RANGE, { region: 'VN', userId: u1 }).filters).toMatchObject({ region: 'VN', userId: u1 });
    const w = await run(exp.walletTransactionsPlan(RANGE, { region: 'VN', userId: u1 }));
    expect(w.data).toHaveLength(1);
    expect(w.col(w.data[0], 'user_id')).toBe(u1);
  });

  it('a reversal row (refund) carries the region of the order and the filter finds it', async () => {
    const o = await mkOrder('MY');
    const u = randomUUID();
    await credit(u, o, 100);
    await refund(o, '500.00');
    const my = await run(plans.commission('MY'));
    const movements = my.data.map((r) => my.col(r, 'movement')).sort();
    expect(movements).toContain('REVERSAL');
    expect(movements).toContain('CREDIT');
    for (const r of my.data) expect(my.col(r, 'region')).toBe('MY');
    const w = await run(plans.wallet('MY'));
    expect(w.data.map((r) => w.col(r, 'ref_type')).sort()).toEqual(['commission_ledger', 'commission_ledger_reverse']);
  });
});
