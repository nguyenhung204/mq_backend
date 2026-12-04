import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import { PermissionScope } from '../../../common/constants/permissions';
import { ProductStatus } from '../../../common/constants/product-status';
import { UserRole } from '../../../common/constants/user-role';
import { ErrorCode } from '../../../common/errors/error-codes';
import { RbacService } from '../../../common/rbac/rbac.service';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { KIT_NOW, openDividendSettlementDb, Q3 } from '../../../common/testing/dividend-settlement-kit';
import { CountryRegions1724810000000 } from '../../../database/migrations/1724810000000-CountryRegions';
import { ManualOrders1724870000000 } from '../../../database/migrations/1724870000000-ManualOrders';
import { CommissionReportService } from '../../commission/commission-report.service';
import { CommissionLedger } from '../../commission/entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from '../../commission/entities/monthly-volume-snapshot.entity';
import { QuarterlyFxLock } from '../../commission/entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from '../../commission/entities/quarterly-rank-snapshot.entity';
import { GlobalFundSettlement, SettlementBatch } from '../../commission/entities/settlement-batch.entity';
import { Region } from '../../regions/entities/region.entity';
import { RegionsService } from '../../regions/regions.service';
import { User } from '../../users/entities/user.entity';
import { UsersRepository } from '../../users/users.repository';
import { UsersService } from '../../users/users.service';
import { ManualOrderDto } from '../dto/manual-order.dto';
import { Order } from '../entities/order.entity';
import { OrderRepository } from '../shared/order.repository';
import { OrderSalesEligibilityService } from '../shared/order-sales-eligibility.service';
import { CheckoutService } from './checkout.service';
import { manualCompletionInstant } from './manual-completion-date';
import { ManualOrderService } from './manual-order.service';

/** MQ-01 on real Postgres: manual orders and the figures that were already closed when one is typed in. */
const URL = process.env.TEST_DB_URL;
const suite = URL ? describe : describe.skip;

suite('MQ-01 manual order: create, check the date, closed months and quarters (real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let checkout: CheckoutService;
  let manual: ManualOrderService;
  let report: CommissionReportService;
  let repo: OrderRepository;
  const lock = { state: jest.fn(async () => ({ locked: false })) };
  const stock = { reserve: jest.fn() };
  const history = { insert: jest.fn() };
  const notify = { toUser: jest.fn(), toUsers: jest.fn(), toShopOwner: jest.fn() };
  const mail = { send: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const variant = { id: randomUUID(), shopId: randomUUID(), productId: randomUUID(), sku: 'S1', sellingPrice: '10.00' };
  const address = { fullName: 'B', phone: '1', line1: 'a', city: 'c' };
  const admin = [UserRole.ADMIN];
  let buyer: string;

  const create = (over: Record<string, unknown> = {}, roles = admin) =>
    checkout.createManualOrder('00000000-0000-4000-8000-00000000000a', roles, {
      buyerId: buyer,
      items: [{ variantId: variant.id, quantity: 3 }],
      shippingAddress: address,
      completionDate: '2026-08-03',
      reason: 'paid in cash at the shop',
      ...over,
    });
  const row = async (id: string) => (await ds.getRepository(Order).findOneByOrFail({ id }));
  const sale = async (subtotal: string, eligibleAt: string, recordedAt: string | null = null) => {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id, code: `S${id.slice(0, 8)}`, buyerId: buyer, shopId: variant.shopId, status: 'DELIVERED',
      subtotal, shippingFee: '0.00', total: subtotal, paymentMethod: 'OFF_PLATFORM', shippingAddress: address,
      salesEligibleAt: new Date(eligibleAt),
      manualCompletedAt: recordedAt ? new Date(eligibleAt) : null,
      manualRecordedAt: recordedAt ? new Date(recordedAt) : null,
    } as never);
    return id;
  };
  const batch = async (period: string, policy: string, completedAt: string) => {
    await ds.query(`INSERT INTO settlement_batches (period_year_month, policy_key, status) VALUES ($1, $2, 'COMPLETED')`, [period, policy]);
    await ds.query(`UPDATE settlement_batches SET updated_at = $3 WHERE period_year_month = $1 AND policy_key = $2`, [period, policy, completedAt]);
  };

  beforeAll(async () => {
    ds = await openScratchDb('t_manual_order', {
      entities: [User, Order, QuarterlyRankSnapshot, Region, CommissionLedger, GlobalFundSettlement, QuarterlyFxLock, SettlementBatch, MonthlyVolumeSnapshot],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new CountryRegions1724810000000().up(qr);
    await qr.release();
    const users = new UsersService(new UsersRepository(ds.getRepository(User)));
    repo = new OrderRepository(ds.getRepository(Order));
    buyer = randomUUID();
    await ds.query(`INSERT INTO users (id, email, password_hash, roles, full_name) VALUES ($1, 'buyer-b@example.com', 'x', 'BUYER', 'B')`, [buyer]);
    const shipping = { quote: jest.fn(async () => ({ fee: '60.00' })) };
    checkout = new CheckoutService(
      ds, repo,
      { insertMany: jest.fn(), findByOrderId: jest.fn(async () => []) } as never,
      history as never,
      { findByIds: jest.fn(async () => [variant]) } as never,
      { findByWarehouseAndVariant: jest.fn(async () => ({ availableStock: 100 })) } as never,
      { findAllByShop: jest.fn(async () => [{ id: 'wh-1' }]) } as never,
      { findById: jest.fn(async () => ({ id: variant.productId, title: 'P', status: ProductStatus.ACTIVE, images: [] })) } as never,
      // no bank details: a normal off-platform checkout would be refused, a manual one is not
      { findById: jest.fn(async () => ({ id: variant.shopId, ownerId: randomUUID(), status: 'APPROVED', isSuspended: false, bankInfo: null })) } as never,
      users,
      shipping as never,
      { resolveInitialStatus: () => ({ status: OrderStatus.PENDING, paidAt: null }) } as never,
      stock as never,
      notify as never,
      mail as never,
      { can: () => true, getScope: (r: UserRole[]) => (r.includes(UserRole.ADMIN) ? PermissionScope.ALL : PermissionScope.SELF) } as never,
      audit as never,
      { resolveSnapshot: async () => ({ displayCurrency: 'TWD', fxRate: '1', fxAsOf: new Date(), displayTotal: null }) } as never,
      new RegionsService(ds.getRepository(Region)),
    );
    manual = new ManualOrderService(
      ds, users, shipping as never,
      new OrderSalesEligibilityService(ds, repo, {} as never, {} as never, {} as never, audit as never),
      lock as never,
      new RbacService(),
    );
    report = new CommissionReportService(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(CommissionLedger),
      ds.getRepository(GlobalFundSettlement), ds.getRepository(QuarterlyFxLock),
      { getGlobalFundPercent: async () => 0.02 } as never,
      { getGlobalFundTiers: async () => [] } as never,
      { get: async () => false } as never,
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_manual_order');
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    await ds.query('DELETE FROM orders');
    await ds.query('DELETE FROM settlement_batches');
  });

  it('creates a PENDING order for the buyer without bank details or a bill: stock 3, fee from Settings, reason kept internal', async () => {
    const r = await create();
    expect(r.data).toMatchObject({ buyerId: buyer, status: 'PENDING', manual: true, shippingFee: 60, total: 90, unpaidProofDueAt: null });
    expect(stock.reserve).toHaveBeenCalledWith([expect.objectContaining({ variantId: variant.id, quantity: 3 })], expect.anything());
    const saved = await row(r.data.id);
    expect(saved.manualCompletedAt?.toISOString()).toBe('2026-08-02T16:00:00.000Z');
    expect(saved).toMatchObject({ manualReason: 'paid in cash at the shop', manualCreatedBy: '00000000-0000-4000-8000-00000000000a', paymentMethod: 'OFF_PLATFORM' });
    expect(history.insert.mock.calls[0][0].note).not.toContain('cash');
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.order.manual_create',
        meta: expect.objectContaining({ reason: 'paid in cash at the shop', completionDate: '2026-08-03' }),
      }),
    );
    expect(notify.toUser.mock.calls[0][1]).toBe('Order created for you');
    expect(mail.send.mock.calls[0][0].variables.message).not.toContain('complete payment');
    expect(JSON.stringify(r.data)).not.toContain('cash');
  });

  it('a typed shipping fee (also 0) replaces the Settings fee; a non-admin is refused', async () => {
    expect((await create({ shippingFee: 0 })).data).toMatchObject({ shippingFee: 0, total: 30 });
    expect((await create({ shippingFee: 25 })).data).toMatchObject({ shippingFee: 25, total: 55 });
    await expect(create({}, [UserRole.SELLER])).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(manual.checkDate([UserRole.CS], '2026-08-03')).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(manual.findBuyer([UserRole.BUYER], buyer)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('the reason, the date and a whole shipping fee are required by the request itself', async () => {
    const errors = async (over: Record<string, unknown>) =>
      (await validate(plainToInstance(ManualOrderDto, {
        buyerId: '00000000-0000-4000-8000-000000000001', completionDate: '2026-08-03', reason: 'cash sale',
        items: [{ variantId: '00000000-0000-4000-8000-000000000002', quantity: 1 }], shippingAddress: address, ...over,
      }))).map((e) => e.property);
    expect(await errors({})).toEqual([]);
    expect(await errors({ reason: undefined })).toEqual(['reason']);
    expect(await errors({ reason: '   a   ' })).toEqual(['reason']);
    expect(await errors({ completionDate: '03/08/2026' })).toEqual(['completionDate']);
    expect(await errors({ shippingFee: 1.5 })).toEqual(['shippingFee']);
    expect(await errors({ shippingFee: -1 })).toEqual(['shippingFee']);
    expect(() => manualCompletionInstant('2026-02-30')).toThrow();
  });

  it('finds the buyer by ID or email, with the last address and the default fee', async () => {
    await create();
    for (const q of [buyer, 'Buyer-B@example.com']) {
      expect((await manual.findBuyer(admin, q)).data).toMatchObject({
        id: buyer, email: 'buyer-b@example.com', defaultShippingFee: 60, lastShippingAddress: expect.objectContaining({ line1: 'a' }),
      });
    }
    await expect(manual.findBuyer(admin, 'nobody@example.com')).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
  });

  it('check-date compares the ELIGIBLE date (completion + 7 days) with closed months and quarters', async () => {
    await batch('2026-10', 'monthly-commission-v1', '2026-11-01T00:00:00Z');
    await batch('2026Q3', 'quarterly-global-v1', '2026-10-05T00:00:00Z');
    const now = new Date('2026-11-15T03:00:00Z');
    // completed 28/09, eligible 05/10: counts in October / Q4, not in the closed Q3
    expect((await manual.checkDate(admin, '2026-09-28', now)).data).toEqual({
      completionDate: '2026-09-28', eligibleDate: '2026-10-05', isFuture: false,
      closedTeamMonth: '2026-10', closedGlobalQuarter: null, lockedDividendQuarter: null,
    });
    lock.state.mockResolvedValueOnce({ locked: true });
    expect((await manual.checkDate(admin, '2026-08-03', now)).data).toMatchObject({
      closedTeamMonth: null, closedGlobalQuarter: '2026Q3', lockedDividendQuarter: '2026Q3',
    });
    expect(lock.state).toHaveBeenLastCalledWith('2026Q3', now);
    expect((await manual.checkDate(admin, '2026-11-15', now)).data.isFuture).toBe(false);
    expect((await manual.checkDate(admin, '2026-11-16', now)).data.isFuture).toBe(true);
  });

  it('a closed month and quarter keep their volume when a manual order is typed in afterwards', async () => {
    await sale('100.00', '2026-08-10T00:00:00Z');
    await batch('2026-08', 'monthly-commission-v1', '2026-09-01T00:00:00Z');
    await batch('2026Q3', 'quarterly-global-v1', '2026-10-05T00:00:00Z');
    const volumes = async (month: string) => {
      const r = await report.getCommissionReport(month);
      return [r.gmv, r.globalGmv];
    };
    expect(await volumes('2026-08')).toEqual(['100.00', '100.00']);
    await sale('40.00', '2026-08-11T00:00:00Z', '2026-11-01T00:00:00Z'); // typed in after both closed
    expect(await volumes('2026-08')).toEqual(['100.00', '100.00']);
    await sale('7.00', '2026-08-12T00:00:00Z', '2026-08-20T00:00:00Z'); // manual, but recorded before the close
    expect(await volumes('2026-08')).toEqual(['107.00', '107.00']);
    await sale('5.00', '2026-07-12T00:00:00Z', '2026-09-15T00:00:00Z'); // July is open, Q3 not yet closed then
    expect(await volumes('2026-07')).toEqual(['5.00', '112.00']);
  });

  it('a manual order never expires for a missing or unhandled bill, and the list can filter on it', async () => {
    const m = (await create()).data.id;
    const normal = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id: normal, code: 'N1', buyerId: buyer, shopId: variant.shopId, status: 'PENDING',
      subtotal: '1.00', shippingFee: '0.00', total: '1.00', paymentMethod: 'OFF_PLATFORM', shippingAddress: address,
    } as never);
    const later = new Date(Date.now() + 3600_000);
    expect((await repo.findUnpaidNoBillExpired(later)).map((o) => o.id)).toEqual([normal]);
    await ds.query(`UPDATE orders SET payment_proof_url = 'u', payment_first_proof_at = now()`);
    expect((await repo.findStaleBillCandidates({ firstProofBefore: later })).map((o) => o.id)).toEqual([normal]);
    expect((await repo.findStaleProofPendingReview(later)).map((o) => o.id)).toEqual([normal]);
    const list = async (flag?: boolean) => (await repo.list({ manual: flag, page: 1, pageSize: 10 })).items.map((o) => o.id).sort();
    expect(await list(true)).toEqual([m]);
    expect(await list(false)).toEqual([normal]);
    expect(await list()).toEqual([m, normal].sort());
  });

  it('the migration adds the columns to an existing table, can run twice, and goes down', async () => {
    const runner = ds.createQueryRunner();
    const migration = new ManualOrders1724870000000();
    const columns = ['manual_completed_at', 'manual_recorded_at', 'manual_reason', 'manual_created_by'];
    const has = async () => Promise.all(columns.map((c) => runner.hasColumn('orders', c)));
    try {
      await migration.down(runner);
      expect(await has()).toEqual([false, false, false, false]);
      await migration.up(runner);
      await migration.up(runner);
      expect(await has()).toEqual([true, true, true, true]);
    } finally {
      await runner.release();
    }
  });
});

suite('MQ-01 a LOCKED dividend quarter does not move when a back-dated manual order becomes eligible (real DB)', () => {
  jest.setTimeout(120000);
  let kit: Awaited<ReturnType<typeof openDividendSettlementDb>>;

  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_manual_div');
    await kit.setXX(0);
  });
  afterAll(async () => {
    await dropScratchDb(kit.ds, 't_manual_div');
  });

  it('only a manual order recorded after the lock instant is left out', async () => {
    const markManual = (id: string, recordedAt: Date) =>
      kit.ds.query(`UPDATE orders SET manual_completed_at = sales_eligible_at, manual_recorded_at = $2 WHERE id = $1`, [id, recordedAt]);
    await kit.mkOrder('1000.00');
    const base = async (q = Q3) => (await kit.report.report(q)).totals.salesBaseCents;
    expect((await kit.report.report(Q3)).locked).toBe(true);
    expect(await base()).toBe(100000);
    await markManual(await kit.mkOrder('500.00'), KIT_NOW);
    expect(await base()).toBe(100000);
    await markManual(await kit.mkOrder('200.00'), new Date('2026-08-20T00:00:00Z'));
    expect(await base()).toBe(120000);
    // a quarter that is still open takes it
    await markManual(await kit.mkOrder('300.00', { eligibleAt: '2026-10-10T04:00:00.000Z' }), KIT_NOW);
    expect(await base('2026Q4')).toBe(30000);
  });
});
