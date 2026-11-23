import 'reflect-metadata';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { CommissionLedgerStatus, CommissionType } from '../../../common/constants/commission.constants';
import { ORDER_REFUNDED_EVENT, OrderRefundedPayload } from '../../../common/constants/order-events';
import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { RbacService } from '../../../common/rbac/rbac.service';
import { assertMoneyInvariants, c100, clawCum, csvRecords, m100, parseCsvText } from '../../../common/testing/refund-oracle';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../../database/migrations/1724800000000-RefundCases';
import { SystemSettings1724700000000 } from '../../../database/migrations/1724700000000-SystemSettings';
import { AuditLog } from '../../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../../infra/logging/audit-log.repository';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AccountingExportService } from '../../accounting-export/accounting-export.service';
import { InMemoryExportLimiter } from '../../accounting-export/export-limiter';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { CommissionLedgerService } from '../../commission/commission-ledger.service';
import { CommissionBaseOrder } from '../../commission/entities/commission-base-order.entity';
import { CommissionLedger } from '../../commission/entities/commission-ledger.entity';
import { OrderRefundCommissionListener } from '../../commission/order-refund-commission.listener';
import { Region } from '../../regions/entities/region.entity';
import { SystemSettingHistory } from '../../settings/entities/system-setting-history.entity';
import { SystemSetting } from '../../settings/entities/system-setting.entity';
import { SettingsService } from '../../settings/settings.service';
import { Shop } from '../../shops/entities/shop.entity';
import { User } from '../../users/entities/user.entity';
import { UsersRepository } from '../../users/users.repository';
import { UsersService } from '../../users/users.service';
import { WalletTransaction } from '../../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../../wallet/wallet-ledger.service';
import { OrderProofFile } from '../entities/order-proof-file.entity';
import { OrderStatusHistory } from '../entities/order-status-history.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { SellerSettlement } from '../entities/seller-settlement.entity';
import { RefundCaseEvent } from '../refund-cases/entities/refund-case-event.entity';
import { RefundCase } from '../refund-cases/entities/refund-case.entity';
import { parseRefundCaseFilter } from '../refund-cases/refund-case-query';
import { RefundCaseStatus } from '../refund-cases/refund-case.constants';
import { RefundCaseRecorder } from '../refund-cases/refund-case.recorder';
import { RefundCasesService } from '../refund-cases/refund-cases.service';
import { SellerSettlementRepository } from '../settlements/seller-settlement.repository';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderRepository } from '../shared/order.repository';
import { OrderSalesEligibilityService } from '../shared/order-sales-eligibility.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { RmaRepository } from './rma.repository';
import { RmaService } from './rma.service';

/**
 * AREA D, the RMA / refund-case workflow wired for real (real RmaService, RefundCasesService, RBAC + shop access,
 * CommissionLedgerService, accounting export; only notifications are stubbed) and checked against INDEPENDENT oracles.
 *
 * Sources (spec text):
 *  - RMA window: 7 days after delivery (order.constants RMA_WINDOW_DAYS = 7; Dac_ta "het thoi han tra hang"; TEST-GUIDE C1-e).
 *    SPEC AMBIGUOUS: the text says "within 7 days", it does not say whether the exact 7x24h instant still counts.
 *  - TEST-GUIDE C1-a: partial refundAmount: ADMIN or the SELLER of the shop; CS / WAREHOUSE with an amount -> 400 RMA_REFUND_AMOUNT_INVALID;
 *    CS without an amount (full) is allowed. Decision "RBAC matrix on the server is right".
 *  - TEST-GUIDE C1-b: clawback floor(C x R_cum / T) - previous, refunds add up; full refund = 100%.
 *  - TEST-GUIDE C2-a: case OPEN -> SELLER_MARKED_PAID -> buyer confirm -> CLOSED; 3 disputes then 409 DISPUTE_LIMIT; override needs a reason;
 *    the shop owner who is also the buyer cannot confirm alone; the events are append-only.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('AREA D RMA / refund-case rules, real wiring (real DB)', () => {
  jest.setTimeout(240000);
  let ds: DataSource;
  let events: EventEmitter2;
  let audit: AuditLogger;
  let settings: SettingsService;
  let walletLedger: WalletLedgerService;
  let commission: CommissionLedgerService;
  let listener: OrderRefundCommissionListener;
  let rmaSvc: RmaService;
  let cases: RefundCasesService;
  let exporter: AccountingExportService;
  const refunded: OrderRefundedPayload[] = [];
  const notify = {
    toUser: jest.fn(async () => undefined),
    toPayoutStaff: jest.fn(async () => undefined),
    toShopOwner: jest.fn(async () => undefined),
    dispatch: jest.fn(async () => undefined),
  };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const DAY = 86_400_000;

  beforeAll(async () => {
    ds = await openScratchDb('t_aread_rma', {
      entities: [
        User, Shop, Order, OrderStatusHistory, OrderProofFile, RmaRequest, RefundCase, RefundCaseEvent, SellerSettlement,
        Wallet, WalletTransaction, CommissionLedger, CommissionBaseOrder, SystemSetting, SystemSettingHistory, AuditLog, Region,
      ],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
    await qr.query('DROP TABLE IF EXISTS "refund_cases"');
    for (const m of [new SystemSettings1724700000000(), new RefundCases1724800000000()]) await m.up(qr);
    await qr.release();
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei') ON CONFLICT DO NOTHING`);

    events = new EventEmitter2();
    audit = new AuditLogger(
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
      new AuditLogRepository(ds.getRepository(AuditLog)),
      ds,
    );
    settings = new SettingsService(ds, audit, events);
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
    const usersSvc = new UsersService(new UsersRepository(ds.getRepository(User)));
    // 1 TWD of commission = exactly 1 point
    commission = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      walletLedger,
      notify as never,
      audit,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: 1 } }) } as never,
      { getPointUsdValue: async () => 1 } as never,
    );
    listener = new OrderRefundCommissionListener(commission, audit);
    events.on(ORDER_REFUNDED_EVENT, (p: OrderRefundedPayload) => refunded.push(p));

    const orderRepo = new OrderRepository(ds.getRepository(Order));
    const rmaRepo = new RmaRepository(ds.getRepository(RmaRequest));
    const historyRepo = new OrderStatusHistoryRepository(ds.getRepository(OrderStatusHistory));
    const salesEligibility = new OrderSalesEligibilityService(
      ds, orderRepo, rmaRepo, new SellerSettlementRepository(ds.getRepository(SellerSettlement)), events, audit,
    );
    const recorder = new RefundCaseRecorder(audit, notify as never);
    recorder.now = () => new Date();
    const shopsStub = {
      findById: async (id: string) => ds.getRepository(Shop).findOne({ where: { id } }),
      findByOwnerId: async (ownerId: string) => ds.getRepository(Shop).findOne({ where: { ownerId } }),
      resolveShopForInventoryActor: async (ownerId: string) => ds.getRepository(Shop).findOneOrFail({ where: { ownerId } }),
      resolveStaffBoundShopId: (id: string, roles: UserRole[]) => usersSvc.resolveStaffBoundShopId(id, roles),
    };
    rmaSvc = new RmaService(
      ds, rmaRepo, orderRepo, historyRepo,
      { listForRma: async () => [] } as never,
      { findByOrderId: async () => [] } as never,
      usersSvc, notify as never,
      new OrderAccessService(new RbacService(), shopsStub as never),
      audit, shopsStub as never, events, salesEligibility, recorder,
    );
    cases = new RefundCasesService(ds, recorder, rmaSvc, settings);
    exporter = new AccountingExportService(ds, audit, settings, new InMemoryExportLimiter());
    exporter.pageSize = 3;
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_aread_rma');
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    refunded.length = 0;
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    // no TRUNCATE: the refund-case events are append-only (the guard refuses it); every test uses fresh random ids
  });
  afterEach(() => jest.restoreAllMocks());

  // ---- fixtures -------------------------------------------------------------------------
  const auth = (id: string, roles: UserRole[]): AuthUser => ({ id, email: `${id}@mq.test`, roles }) as AuthUser;
  async function mkUser(label: string, roles: UserRole[], name?: string) {
    const id = randomUUID();
    await ds.getRepository(User).insert({
      id, email: `${label}-${id.slice(0, 6)}@mq.test`, passwordHash: 'h', fullName: name ?? label, roles, status: UserStatus.ACTIVE, regionCode: 'TW',
    } as never);
    return id;
  }
  async function mkShop(ownerId: string, name: string) {
    const id = randomUUID();
    await ds.getRepository(Shop).insert({ id, ownerId, name: `${name}-${id.slice(0, 6)}`, taxId: String(10_000_000 + Math.floor(Math.random() * 89_999_999)), countryCode: 'TW', documentUrl: 'https://example.com/d.pdf' } as never);
    return id;
  }
  async function mkOrder(buyerId: string, shopId: string, subtotal: string, o: { shipping?: string; deliveredAt?: Date } = {}) {
    const id = randomUUID();
    const total = m100(c100(subtotal) + c100(o.shipping ?? '0.00'));
    const deliveredAt = o.deliveredAt ?? new Date(Date.now() - DAY);
    await ds.getRepository(Order).insert({
      id, code: `ORD-${id.slice(0, 8)}`, regionCode: 'TW', buyerId, shopId, status: OrderStatus.DELIVERED,
      paymentMethod: PaymentMethod.OFF_PLATFORM, subtotal, shippingFee: o.shipping ?? '0.00', total, currency: 'TWD',
      paidAt: new Date(deliveredAt.getTime() - 3_600_000), deliveredAt, salesEligibleAt: new Date(Date.now() - 3 * DAY),
      shippingAddress: { fullName: 'B', phone: '0912345678', line1: 'Taipei 101', city: 'Taipei' },
    } as never);
    return { id, total };
  }
  const bank = { bankName: 'Cathay', accountNumber: '111222', accountName: 'Buyer' };
  const createRma = (buyer: string, orderId: string) => rmaSvc.create(buyer, [UserRole.BUYER], orderId, { reason: 'defect', bankInfo: bank });
  const orderRow = (id: string) => ds.getRepository(Order).findOneOrFail({ where: { id } });
  const rmaRow = (id: string) => ds.getRepository(RmaRequest).findOneOrFail({ where: { id } });
  const code = (e: unknown) => (e as { response?: { error?: { code?: string } } }).response?.error?.code;
  const debitedOf = async (rowId: string) =>
    BigInt((await ds.query(`SELECT COALESCE(SUM(ROUND(amount * 100)), 0)::text AS s FROM wallet_transactions WHERE meta->>'reversal'='true' AND meta->>'originalLedgerId'=$1`, [rowId]))[0].s);
  const referral = (user: string, buyer: string, orderId: string, twd: number, subtotal: number) =>
    commission.creditIdempotent({
      type: CommissionType.REFERRAL, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: twd, baseAmount: subtotal, ratePercent: 5,
      idempotencyKey: `REFERRAL:${orderId}`, sourceOrderId: orderId, sourceBuyerId: buyer,
    });
  /** approve -> ship -> receive -> accept: the RMA is REFUND_PENDING and its case is OPEN */
  async function toRefundPending(rmaId: string, buyer: string, seller: string) {
    await rmaSvc.markReturnShipped(buyer, [UserRole.BUYER], rmaId, { trackingCode: `TRK-${rmaId.slice(0, 4)}` });
    await rmaSvc.markReturnReceived(seller, [UserRole.SELLER], rmaId);
    await rmaSvc.acceptReturn(seller, [UserRole.SELLER], rmaId);
    const c = await ds.getRepository(RefundCase).findOneOrFail({ where: { sourceId: rmaId } });
    await ds.query(`UPDATE rma_requests SET refund_proof_url = $1 WHERE id = $2`, ['https://example.com/proof.jpg', rmaId]);
    return c;
  }

  // ===========================================================================================
  // W. RMA window: 7 days
  // ===========================================================================================
  describe('W RMA window (7 days after delivery)', () => {
    const D = new Date('2026-11-01T04:00:00.000Z');
    const DEADLINE = D.getTime() + 7 * DAY;
    it.each([
      ['1 ms before the deadline', DEADLINE - 1, true],
      ['exactly 7x24h after delivery (SPEC AMBIGUOUS: inclusive today)', DEADLINE, true],
      ['1 ms after the deadline', DEADLINE + 1, false],
      ['3 days after', D.getTime() + 3 * DAY, true],
      ['8 days after', D.getTime() + 8 * DAY, false],
    ])('%s', async (_label, now, ok) => {
      const buyer = await mkUser('buyer', [UserRole.BUYER]);
      const shop = await mkShop(await mkUser('seller', [UserRole.SELLER]), 'Shop');
      const o = await mkOrder(buyer, shop, '1000.00', { deliveredAt: D });
      jest.spyOn(Date, 'now').mockReturnValue(now);
      if (ok) {
        const r = await createRma(buyer, o.id);
        expect(r.data.status).toBe(RmaStatus.REQUESTED);
      } else {
        await expect(createRma(buyer, o.id)).rejects.toMatchObject({ response: { error: { code: 'RMA_WINDOW_EXPIRED' } } });
        expect(await ds.getRepository(RmaRequest).count({ where: { orderId: o.id } })).toBe(0);
      }
    });

    it('an order that is not DELIVERED, or somebody else\'s order, never gets an RMA', async () => {
      const buyer = await mkUser('buyer', [UserRole.BUYER]);
      const other = await mkUser('other', [UserRole.BUYER]);
      const shop = await mkShop(await mkUser('seller', [UserRole.SELLER]), 'Shop');
      const o = await mkOrder(buyer, shop, '1000.00');
      await expect(createRma(other, o.id)).rejects.toBeDefined();
      await ds.query(`UPDATE orders SET status='SHIPPED' WHERE id=$1`, [o.id]);
      await expect(createRma(buyer, o.id)).rejects.toMatchObject({ response: { error: { code: 'RMA_NOT_ALLOWED' } } });
      expect(await ds.getRepository(RmaRequest).count({ where: { orderId: o.id } })).toBe(0);
    });
  });

  // ===========================================================================================
  // R. who may approve, whole and partial (real RBAC + shop access)
  // ===========================================================================================
  describe('R approve: whole / partial by role (real RBAC)', () => {
    type Who = { name: string; roles: UserRole[]; own?: 'A' | 'B' };
    const people: Who[] = [
      { name: 'seller of the shop', roles: [UserRole.SELLER], own: 'A' },
      { name: 'seller of ANOTHER shop', roles: [UserRole.SELLER], own: 'B' },
      { name: 'ADMIN', roles: [UserRole.ADMIN] },
      { name: 'SUPER_ADMIN', roles: [UserRole.SUPER_ADMIN] },
      { name: 'CS', roles: [UserRole.CS] },
      { name: 'WAREHOUSE', roles: [UserRole.WAREHOUSE] },
      { name: 'ACCOUNTANT', roles: [UserRole.ACCOUNTANT] },
      { name: 'SELLER + CS', roles: [UserRole.SELLER, UserRole.CS], own: 'A' },
      { name: 'BUYER', roles: [UserRole.BUYER] },
    ];
    // ACCOUNTANT has no PROCESS_RMA cell in the server matrix (decision: the matrix is right), so it is refused before the amount rule
    // (FORBIDDEN, not RMA_REFUND_AMOUNT_INVALID) with or without an amount. The amount is blocked for it either way.
    // PARTIAL (with an amount): who may. Decision: ADMIN / SUPER_ADMIN, or the seller of THIS shop without staff roles.
    const mayPartial = new Set(['seller of the shop', 'ADMIN', 'SUPER_ADMIN']);
    // WHOLE (no amount): the seller of the shop and every staff role that reaches the RMA; not another shop's seller, not a buyer.
    const mayWhole = new Set(['seller of the shop', 'ADMIN', 'SUPER_ADMIN', 'CS', 'WAREHOUSE', 'SELLER + CS']);

    async function setup(who: Who) {
      const ownerA = await mkUser('ownerA', [UserRole.SELLER]);
      const ownerB = await mkUser('ownerB', [UserRole.SELLER]);
      const shopA = await mkShop(ownerA, 'Shop A');
      await mkShop(ownerB, 'Shop B');
      const buyer = await mkUser('buyer', [UserRole.BUYER]);
      const o = await mkOrder(buyer, shopA, '1000.00');
      const rma = (await createRma(buyer, o.id)).data;
      const actor = who.own === 'A' ? ownerA : who.own === 'B' ? ownerB : await mkUser('staff', who.roles);
      return { o, rma, actor };
    }
    const untouched = async (orderId: string, rmaId: string) => {
      expect((await rmaRow(rmaId)).status).toBe(RmaStatus.REQUESTED);
      expect((await orderRow(orderId)).status).toBe(OrderStatus.DELIVERED);
      expect(await ds.getRepository(OrderStatusHistory).count({ where: { orderId, toStatus: OrderStatus.REFUND_APPROVED } })).toBe(0);
    };

    it.each(people.map((p) => [p.name, p] as const))('%s: PARTIAL approve (250.00 of 1000.00)', async (_n, who) => {
      const { o, rma, actor } = await setup(who);
      const attempt = rmaSvc.approve(actor, who.roles, rma.id, 'ok', '250.00');
      if (mayPartial.has(who.name)) {
        const r = await attempt;
        expect(r.data.refundAmount).toBe('250.00');
        expect((await orderRow(o.id)).status).toBe(OrderStatus.REFUND_APPROVED);
        expect((await orderRow(o.id)).total).toBe('1000.00');
      } else {
        const e = await attempt.then(() => null, (x: unknown) => x);
        expect(e).not.toBeNull();
        // CS / WAREHOUSE / ACCOUNTANT / SELLER+CS carrying an amount: the documented code; other refusals (shop access, role) are any refusal
        if (['CS', 'WAREHOUSE', 'SELLER + CS'].includes(who.name)) expect(code(e)).toBe('RMA_REFUND_AMOUNT_INVALID');
        if (who.name === 'ACCOUNTANT') expect(code(e)).toBe('FORBIDDEN');
        await untouched(o.id, rma.id);
      }
    });

    it.each(people.map((p) => [p.name, p] as const))('%s: WHOLE approve (no amount)', async (_n, who) => {
      const { o, rma, actor } = await setup(who);
      const attempt = rmaSvc.approve(actor, who.roles, rma.id, 'ok');
      if (mayWhole.has(who.name)) {
        const r = await attempt;
        expect(r.data.refundAmount).toBe('1000.00');
        expect((await orderRow(o.id)).status).toBe(OrderStatus.REFUND_APPROVED);
      } else {
        await expect(attempt).rejects.toBeDefined();
        await untouched(o.id, rma.id);
      }
    });

    it.each([['0.00'], ['0'], ['-5.00'], ['1000.01'], ['12.345'], ['1e3'], ['abc']])(
      'amount %s is refused by an ADMIN and nothing is written; an amount of exactly the remaining total is a whole refund',
      async (amt) => {
        const { o, rma, actor } = await setup({ name: 'ADMIN', roles: [UserRole.ADMIN] });
        await expect(rmaSvc.approve(actor, [UserRole.ADMIN], rma.id, 'x', amt)).rejects.toBeDefined();
        await untouched(o.id, rma.id);
        await expect(rmaSvc.approve(actor, [UserRole.ADMIN], rma.id, 'x', '1000.00')).resolves.toBeDefined();
      },
    );
  });

  // ===========================================================================================
  // L. lifecycle: partial then the rest, commission clawback by the oracle, case, CSV
  // ===========================================================================================
  it('L1 lifecycle: partial 3333.33, then the whole remaining 6656.67: clawback = floor(C x R_cum / T) - prev at each step, REFUNDED + VOID at the end; refund-case CSV reconciles', async () => {
    const upline = await mkUser('upline', [UserRole.SELLER]);
    const sellerOwner = await mkUser('seller', [UserRole.SELLER], '=HYPERLINK("x")');
    const shop = await mkShop(sellerOwner, '+cmd|shop');
    const buyer = await mkUser('buyer', [UserRole.BUYER], '@buyer');
    const admin = await mkUser('admin', [UserRole.ADMIN]);
    const o = await mkOrder(buyer, shop, '9990.00');
    const T = c100(o.total);
    const ref = await referral(upline, buyer, o.id, 499.5, 9990); // 499.50 points
    const C = c100('499.50');

    // ---- partial #1 (the seller chooses the amount)
    const rma1 = (await createRma(buyer, o.id)).data;
    await rmaSvc.approve(sellerOwner, [UserRole.SELLER], rma1.id, 'partial', '3333.33');
    const case1 = await toRefundPending(rma1.id, buyer, sellerOwner);
    expect(case1.status).toBe(RefundCaseStatus.OPEN);
    expect(case1.isPartial).toBe(true);
    expect(case1.amountCents).toBe('333333');
    await cases.markPaid(auth(sellerOwner, [UserRole.SELLER]), case1.id, { note: '-1+2', reference: '=ref' });
    await cases.confirm(auth(buyer, [UserRole.BUYER]), case1.id, { note: 'got it' });
    expect((await ds.getRepository(RefundCase).findOneOrFail({ where: { id: case1.id } })).status).toBe(RefundCaseStatus.CLOSED);
    expect((await orderRow(o.id)).status).toBe(OrderStatus.DELIVERED); // partial: the order stays DELIVERED
    expect((await rmaRow(rma1.id)).status).toBe(RmaStatus.COMPLETED);
    expect(refunded.length).toBeGreaterThanOrEqual(1);
    for (const p of refunded.splice(0)) await listener.handle(p);
    const step1 = clawCum(C, 1n, 1n, c100('3333.33'), T);
    expect(await debitedOf(ref.id)).toBe(step1);
    expect((await ds.getRepository(CommissionLedger).findOneOrFail({ where: { id: ref.id } })).status).toBe(CommissionLedgerStatus.CREDITED);

    // ---- partial #2 = the whole remaining amount (default)
    const rma2 = (await createRma(buyer, o.id)).data;
    const approved2 = await rmaSvc.approve(admin, [UserRole.ADMIN], rma2.id, 'rest');
    expect(approved2.data.refundAmount).toBe('6656.67'); // 9990.00 - 3333.33
    const case2 = await toRefundPending(rma2.id, buyer, sellerOwner);
    expect(case2.isPartial).toBe(true); // the flag is per refund (6656.67 < the order total), even though the order ends REFUNDED
    await cases.markPaid(auth(sellerOwner, [UserRole.SELLER]), case2.id, { note: 'paid' });
    await cases.confirm(auth(buyer, [UserRole.BUYER]), case2.id, {});
    expect((await orderRow(o.id)).status).toBe(OrderStatus.REFUNDED);
    for (const p of refunded.splice(0)) await listener.handle(p);
    expect(await debitedOf(ref.id)).toBe(C); // cumulative = everything credited, never more
    expect(C - step1).toBe(clawCum(C, 1n, 1n, T, T) - step1);
    expect((await ds.getRepository(CommissionLedger).findOneOrFail({ where: { id: ref.id } })).status).toBe(CommissionLedgerStatus.VOID);
    expect(await ds.getRepository(Wallet).findOneOrFail({ where: { userId: upline } }).then((w) => c100(w.availableBalance))).toBe(0n);
    await assertMoneyInvariants(ds);

    // ---- refund-case CSV: oracle = what this test did, not the SQL of the export
    const day = (t: number) => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
    const plan = await exporter.refundCasesPlan(parseRefundCaseFilter({ from: day(Date.now() - 2 * DAY), to: day(Date.now() + DAY), shopId: shop }, { requireRange: true }));
    const { chunks } = await exporter.open(plan, auth(admin, [UserRole.SUPER_ADMIN]));
    const parts: string[] = [];
    for await (const c of chunks) parts.push(c);
    const rows = parseCsvText(parts.join(''));
    const recs = csvRecords(rows);
    const data = recs.filter((r) => !r.case_id.startsWith('TOTAL'));
    const total = recs.filter((r) => r.case_id.startsWith('TOTAL'));
    // two cases; every event is one line; the amount is counted once per case (first event)
    expect([...new Set(data.map((r) => r.case_id))].sort()).toEqual([case1.id, case2.id].sort());
    expect(data.reduce((a, r) => a + c100(r.amount_counted), 0n)).toBe(c100('3333.33') + c100('6656.67'));
    expect(data.reduce((a, r) => a + c100(r.amount_counted), 0n)).toBe(T); // the refunds add up to the order total
    expect(total[0].case_id).toBe(`TOTAL cases=2 events=${data.length}`);
    expect(c100(total[0].amount_counted)).toBe(T);
    for (const r of data) {
      expect(r.event_at_taipei).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+08:00$/);
      expect(new Date(Date.parse(r.event_at_utc) + 8 * 3_600_000).toISOString().replace('Z', '+08:00')).toBe(r.event_at_taipei);
      expect(r.status_now).toBe('CLOSED');
      expect(r.source).toBe('RMA');
    }
    const c1 = data.filter((r) => r.case_id === case1.id);
    expect(c1.map((r) => Number(r.event_seq))).toEqual(c1.map((_r, i) => i + 1)); // 1..n, no gap
    expect(c1[0].event_kind).toBe('CREATED');
    expect(c1[0].is_partial).toBe('true');
    expect(data.filter((r) => r.case_id === case2.id)[0].is_partial).toBe('true');
    // hostile text from names / notes / references never starts with = + - @ (apostrophe in front)
    for (const r of data) for (const k of ['buyer_name', 'shop_name', 'note', 'reference'] as const) expect(/^[=+@\t\r]|^-(?!\d+(\.\d+)?$)/.test(r[k])).toBe(false);
    expect(data.some((r) => r.buyer_name === "'@buyer")).toBe(true);
    expect(data.some((r) => r.shop_name.startsWith("'+cmd|shop"))).toBe(true);
    expect(data.some((r) => r.note === "'-1+2")).toBe(true);
    // OBSERVATION: for an RMA case a reference typed by the seller is not stored (the RMA proof is the truth: the event says so)
    expect(data.some((r) => r.reference === 'RMA transfer proof uploaded')).toBe(true);
    expect(data.some((r) => r.reference.includes('=ref'))).toBe(false);
  });

  // ===========================================================================================
  // C. case: 3 disputes, admin override with a reason, self-confirm, append-only
  // ===========================================================================================
  it('C1 refund case: 3 disputes then 409 DISPUTE_LIMIT; override needs a reason and an admin; a shop owner cannot confirm their own purchase; events are append-only', async () => {
    const sellerOwner = await mkUser('seller', [UserRole.SELLER]);
    const shop = await mkShop(sellerOwner, 'Shop');
    const buyer = await mkUser('buyer', [UserRole.BUYER]);
    const admin = await mkUser('admin', [UserRole.ADMIN]);
    const cs = await mkUser('cs', [UserRole.CS]);
    const seller = auth(sellerOwner, [UserRole.SELLER]);
    const buyerA = auth(buyer, [UserRole.BUYER]);
    const o = await mkOrder(buyer, shop, '1000.00');
    const rma = (await createRma(buyer, o.id)).data;
    await rmaSvc.approve(sellerOwner, [UserRole.SELLER], rma.id, 'ok', '400.00');
    const c = await toRefundPending(rma.id, buyer, sellerOwner);
    await cases.markPaid(seller, c.id, { note: 'paid 1' });
    for (let i = 1; i <= 3; i += 1) {
      await cases.dispute(buyerA, c.id, { note: `not received ${i}` });
      expect((await ds.getRepository(RefundCase).findOneOrFail({ where: { id: c.id } })).status).toBe(RefundCaseStatus.BUYER_DISPUTED);
      await cases.markPaid(seller, c.id, { note: `paid again ${i}` });
    }
    const e4 = await cases.dispute(buyerA, c.id, { note: 'not received 4' }).then(() => null, (x: unknown) => x);
    expect(e4).not.toBeNull();
    expect((e4 as { getStatus(): number }).getStatus()).toBe(409);
    expect(JSON.stringify((e4 as { response: unknown }).response)).toContain('DISPUTE_LIMIT');
    expect((await ds.getRepository(RefundCase).findOneOrFail({ where: { id: c.id } })).status).toBe(RefundCaseStatus.SELLER_MARKED_PAID);
    expect(await ds.getRepository(RefundCaseEvent).count({ where: { caseId: c.id, kind: 'BUYER_DISPUTE' as never } })).toBe(3);

    // override: a reason (>= 3 chars) and an admin role are mandatory; the case does not move without them
    const before = await ds.getRepository(RefundCaseEvent).count({ where: { caseId: c.id } });
    await expect(cases.override(auth(admin, [UserRole.ADMIN]), c.id, { toStatus: RefundCaseStatus.BUYER_DISPUTED, reason: '' })).rejects.toBeDefined();
    await expect(cases.override(auth(admin, [UserRole.ADMIN]), c.id, { toStatus: RefundCaseStatus.BUYER_DISPUTED, reason: 'ab' })).rejects.toBeDefined();
    await expect(cases.override(auth(cs, [UserRole.CS]), c.id, { toStatus: RefundCaseStatus.BUYER_DISPUTED, reason: 'support decision' })).rejects.toBeDefined();
    await expect(cases.override(buyerA, c.id, { toStatus: RefundCaseStatus.CLOSED, reason: 'support decision' })).rejects.toBeDefined();
    expect(await ds.getRepository(RefundCaseEvent).count({ where: { caseId: c.id } })).toBe(before);
    await cases.override(auth(admin, [UserRole.ADMIN]), c.id, { toStatus: RefundCaseStatus.BUYER_DISPUTED, reason: 'buyer phoned support' });
    const ev = await ds.getRepository(RefundCaseEvent).find({ where: { caseId: c.id }, order: { seq: 'ASC' } });
    expect(ev.length).toBe(before + 1);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_e, i) => i + 1));
    expect(ev[ev.length - 1].kind).toBe('ADMIN_OVERRIDE');
    expect(ev[ev.length - 1].note).toContain('buyer phoned support');

    // append-only: no UPDATE, no DELETE of an event, no DELETE of the case
    await expect(ds.query(`UPDATE refund_case_events SET note = 'tampered' WHERE case_id = $1`, [c.id])).rejects.toBeDefined();
    await expect(ds.query(`DELETE FROM refund_case_events WHERE case_id = $1`, [c.id])).rejects.toBeDefined();
    await expect(ds.query(`DELETE FROM refund_cases WHERE id = $1`, [c.id])).rejects.toBeDefined();
    expect((await ds.getRepository(RefundCaseEvent).find({ where: { caseId: c.id } })).length).toBe(ev.length);

    // the shop owner who is also the buyer cannot confirm alone (409 SELF_DEALING)
    const o2 = await mkOrder(sellerOwner, shop, '500.00');
    const rma2 = (await createRma(sellerOwner, o2.id)).data;
    await rmaSvc.approve(admin, [UserRole.ADMIN], rma2.id, 'ok', '100.00');
    const c2 = await toRefundPending(rma2.id, sellerOwner, sellerOwner);
    await cases.markPaid(seller, c2.id, { note: 'paid' });
    const self = await cases.confirm(auth(sellerOwner, [UserRole.SELLER, UserRole.BUYER]), c2.id, {}).then(() => null, (x: unknown) => x);
    expect(self).not.toBeNull();
    expect((self as { getStatus(): number }).getStatus()).toBe(409);
    expect(JSON.stringify((self as { response: unknown }).response)).toContain('SELF_DEALING');
    expect((await ds.getRepository(RefundCase).findOneOrFail({ where: { id: c2.id } })).status).toBe(RefundCaseStatus.SELLER_MARKED_PAID);
    expect((await rmaRow(rma2.id)).status).not.toBe(RmaStatus.COMPLETED);
    // the same refusal on the RMA route itself (second layer)
    const selfRma = await rmaSvc.confirmCompleted(sellerOwner, [UserRole.SELLER, UserRole.BUYER], rma2.id).then(() => null, (x: unknown) => x);
    expect(selfRma).not.toBeNull();
    expect((selfRma as { getStatus(): number }).getStatus()).toBe(409);
    expect(JSON.stringify((selfRma as { response: unknown }).response)).toContain('SELF_DEALING');
    expect((await rmaRow(rma2.id)).status).not.toBe(RmaStatus.COMPLETED);
    // an admin can close it, and the clawback path then runs for that order
    await cases.override(auth(admin, [UserRole.ADMIN]), c2.id, { toStatus: RefundCaseStatus.BUYER_CONFIRMED, reason: 'support closes it' });
    expect((await rmaRow(rma2.id)).status).toBe(RmaStatus.COMPLETED);
  });
});
