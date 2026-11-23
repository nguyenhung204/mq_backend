import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { PayoutStatus } from '../../../common/constants/payout-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { ErrorCode } from '../../../common/errors/error-codes';
import { dropScratchDb, openScratchDb, scratchSchemaOf } from '../../../common/testing/scratch-db';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { SellerSettlement } from '../../orders/entities/seller-settlement.entity';
import { SellerSettlementRepository } from '../../orders/settlements/seller-settlement.repository';
import { Wallet } from '../../wallet/entities/wallet.entity';
import { WalletTransaction } from '../../wallet/entities/wallet-transaction.entity';
import { code, oc, of } from '../../wallet/wallet-money.fixture';
import { SellerPayoutItem } from '../entities/seller-payout-item.entity';
import { SellerPayout } from '../entities/seller-payout.entity';
import { SellerPayoutRepository } from './seller-payout.repository';
import { SellerPayoutService } from './seller-payout.service';

/**
 * Area B, seller settlement + shop reconciliation slip (payout), real Postgres.
 * Rule sources: seller-payout.repository.ts (slip creation / approve / reject are single transactions on locked rows),
 * seller-payout.service.ts create (net = max(0, gross - gross x fee% - shipping)), approve ("Off-platform: reconciliation only, do NOT
 * credit seller wallet", Role_Flow_Matrix line 19 "Approve payout doanh thu don -> vi (da tat credit)").
 *
 * Traceability:
 *  B-SET-1 slip totals = oracle (gross, fee, shipping, net), items = settlements        'slip totals'
 *  B-SET-2 a settlement is in at most one slip (parallel create)                        'parallel create'
 *  B-SET-3 approve twice / approve vs reject: one winner, settlement statuses consistent 'approve'
 *  B-SET-4 approve never touches any wallet                                              'no wallet credit'
 *  B-SET-5 crash during slip creation / approval: full rollback                           'crash'
 */
const RUN = Boolean(process.env.TEST_DB_URL);
(RUN ? describe : describe.skip)('seller settlement + payout slip (real PG)', () => {
  let base: DataSource;
  let pool: DataSource;
  let repo: SellerPayoutRepository;
  let service: SellerPayoutService;
  let feePercent = '2.5';
  let shippingByOrder = new Map<string, string>();
  const shopId = randomUUID();

  const accountant: AuthUser = { id: randomUUID(), email: 'acc@x.io', roles: [UserRole.ACCOUNTANT], status: UserStatus.ACTIVE };
  const superAdmin: AuthUser = { id: randomUUID(), email: 'sa@x.io', roles: [UserRole.SUPER_ADMIN], status: UserStatus.ACTIVE };

  beforeAll(async () => {
    const entities = [SellerSettlement, SellerPayout, SellerPayoutItem, Wallet, WalletTransaction];
    base = await openScratchDb('t_seller_payout', { entities, synchronize: true });
    const schema = scratchSchemaOf(base) as string;
    pool = new DataSource({ type: 'postgres', url: process.env.TEST_DB_URL, schema, entities, extra: { max: 8, options: `-c search_path=${schema},public` } });
    await pool.initialize();
    repo = new SellerPayoutRepository(pool.getRepository(SellerPayout), pool.getRepository(SellerPayoutItem), pool);
    service = new SellerPayoutService(
      repo,
      new SellerSettlementRepository(pool.getRepository(SellerSettlement)),
      { requireActive: async () => ({ platformFeePercent: feePercent }) } as never,
      { findById: async (id: string) => ({ id, ownerId: randomUUID(), name: 'S', bankInfo: { bankName: 'B', accountNumber: '1', accountName: 'N' } }), findByOwnerId: async () => null } as never,
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
      { dispatch: jest.fn().mockResolvedValue(undefined) } as never,
      { send: jest.fn().mockResolvedValue(undefined) } as never,
      { findByIdOrFail: async () => ({ email: 'o@x.io' }), resolveStaffBoundShopId: async () => null } as never, // N1: platform staff / admin: no shop limit
      { find: async (o: { where: { id: { value: string[] } } }) => o.where.id.value.map((id) => ({ id, shippingFee: shippingByOrder.get(id) ?? '0.00', code: id.slice(0, 6) })) } as never,
    );
  }, 60000);
  afterAll(async () => {
    if (pool) await pool.destroy();
    if (base) await dropScratchDb(base);
  });

  const mkSettlements = async (amounts: string[], shop = shopId): Promise<SellerSettlement[]> => {
    const rows: SellerSettlement[] = [];
    for (const amount of amounts) {
      const orderId = randomUUID();
      rows.push(await pool.getRepository(SellerSettlement).save(pool.getRepository(SellerSettlement).create({ shopId: shop, orderId, amount, currency: 'TWD', status: SettlementStatus.PENDING_RECONCILE })));
    }
    return rows;
  };
  const slipInput = (rows: SellerSettlement[], createdBy = accountant.id) => ({
    shopId,
    periodStart: new Date(Date.now() - 86400000),
    periodEnd: new Date(Date.now() + 86400000),
    grossRevenue: '0.00',
    platformFee: '0.00',
    shippingFee: '0.00',
    netAmount: '0.00',
    currency: 'TWD',
    createdByUserId: createdBy,
    items: rows.map((s) => ({ settlementId: s.id, orderId: s.orderId, amount: s.amount })),
  });
  const statusOf = async (ids: string[]) =>
    (await pool.query('SELECT id, status FROM seller_settlements WHERE id = ANY($1::uuid[])', [ids])).map((r: { status: string }) => r.status);
  /** each test uses its own shop so the period query only sees its own rows */
  const freshShop = () => randomUUID();

  it('slip totals: gross, platform fee, shipping and net equal the BigInt oracle; items = settlements; no wallet touched', async () => {
    const shop = freshShop(); // own shop: the period query must only see this test's settlements (random order safe)
    const rows = await mkSettlements(['1000.00', '2500.50', '333.33'], shop);
    shippingByOrder = new Map([[rows[0].orderId, '60.00'], [rows[2].orderId, '25.25']]);
    feePercent = '2.5';
    const res = await service.create(superAdmin, { shopId: shop, periodStart: new Date(Date.now() - 86400000).toISOString(), periodEnd: new Date(Date.now() + 86400000).toISOString() } as never);
    const gross = oc('1000.00') + oc('2500.50') + oc('333.33'); // 383383 cents
    // fee = gross x 2.5 / 100, half up on cents: 3833.83 x 0.025 = 95.84575 -> 95.85 (not a tie)
    const fee = (gross * 25n * 2n + 1000n) / 2000n; // gross*25/1000 rounded half up
    const ship = oc('60.00') + oc('25.25');
    const netC = gross - fee - ship;
    expect(res.data).toMatchObject({ grossRevenue: of(gross), platformFee: of(fee), shippingFee: of(ship), netAmount: of(netC < 0n ? 0n : netC), status: PayoutStatus.PENDING });
    expect(res.data.items.map((i: { amount: string }) => i.amount).sort()).toEqual(['1000.00', '2500.50', '333.33'].sort());
    expect(await statusOf(rows.map((r) => r.id))).toEqual([SettlementStatus.INCLUDED_IN_PAYOUT, SettlementStatus.INCLUDED_IN_PAYOUT, SettlementStatus.INCLUDED_IN_PAYOUT]);
    shippingByOrder = new Map();
    // approve: reconciliation only
    await service.approve(accountant, res.data.id);
    expect(await statusOf(rows.map((r) => r.id))).toEqual([SettlementStatus.PAID_OUT, SettlementStatus.PAID_OUT, SettlementStatus.PAID_OUT]);
    expect(await pool.getRepository(Wallet).count()).toBe(0); // no wallet credit
    expect(await pool.getRepository(WalletTransaction).count()).toBe(0);
  });

  it('net never goes below zero when shipping exceeds gross less fee', async () => {
    const shop = freshShop();
    const rows = await mkSettlements(['10.00'], shop);
    shippingByOrder = new Map([[rows[0].orderId, '50.00']]);
    try {
      const res = await service.create(superAdmin, { shopId: shop, periodStart: new Date(Date.now() - 86400000).toISOString(), periodEnd: new Date(Date.now() + 86400000).toISOString() } as never);
      expect(res.data.netAmount).toBe('0.00');
    } finally {
      shippingByOrder = new Map();
    }
  });

  it('parallel create (x10): two slips over the same settlements -> one wins, the other PAYOUT_NO_SETTLEMENTS; one item per settlement', async () => {
    for (let i = 0; i < 10; i++) {
      const rows = await mkSettlements(['10.00', '20.00']);
      const res = await Promise.all([code(repo.insertWithItems(slipInput(rows))), code(repo.insertWithItems(slipInput(rows)))]);
      expect([...res].sort()).toEqual(['OK', ErrorCode.PAYOUT_NO_SETTLEMENTS].sort());
      const items = await pool.query('SELECT count(*)::int AS n, count(DISTINCT settlement_id)::int AS d FROM seller_payout_items WHERE settlement_id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
      expect(items).toEqual([{ n: 2, d: 2 }]);
      expect(await statusOf(rows.map((r) => r.id))).toEqual(['INCLUDED_IN_PAYOUT', 'INCLUDED_IN_PAYOUT']);
    }
  });

  it('approve twice in parallel (x10): one wins, other PAYOUT_NOT_PENDING; approve vs reject: single winner, settlements consistent', async () => {
    for (let i = 0; i < 10; i++) {
      const rows = await mkSettlements(['10.00', '20.00']);
      const slip = await repo.insertWithItems(slipInput(rows));
      const res = await Promise.all([code(repo.approvePending(slip.id, superAdmin.id)), code(repo.approvePending(slip.id, superAdmin.id))]);
      expect([...res].sort()).toEqual(['OK', ErrorCode.PAYOUT_NOT_PENDING].sort());
      expect(await statusOf(rows.map((r) => r.id))).toEqual(['PAID_OUT', 'PAID_OUT']);
    }
    for (let i = 0; i < 10; i++) {
      const rows = await mkSettlements(['10.00', '20.00']);
      const slip = await repo.insertWithItems(slipInput(rows));
      const [ap, rj] = await Promise.all([code(repo.approvePending(slip.id, superAdmin.id)), code(repo.rejectPending(slip.id, superAdmin.id, 'no'))]);
      expect([ap, rj].sort()).toEqual(['OK', ErrorCode.PAYOUT_NOT_PENDING].sort());
      const final = (await pool.getRepository(SellerPayout).findOneByOrFail({ id: slip.id })).status;
      if (ap === 'OK') {
        expect(final).toBe(PayoutStatus.COMPLETED);
        expect(await statusOf(rows.map((r) => r.id))).toEqual(['PAID_OUT', 'PAID_OUT']);
      } else {
        expect(final).toBe(PayoutStatus.REJECTED);
        expect(await statusOf(rows.map((r) => r.id))).toEqual(['PENDING_RECONCILE', 'PENDING_RECONCILE']);
        expect(await pool.getRepository(SellerPayoutItem).countBy({ payoutId: slip.id })).toBe(0);
        // freed settlements can be slipped again
        await repo.insertWithItems(slipInput(rows));
      }
    }
  });

  describe('crash', () => {
    const trigger = async (table: string, event: string, cond: string) => {
      await pool.query(`CREATE OR REPLACE FUNCTION seller_crash_guard() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated database failure' USING ERRCODE = 'P0001'; END $$ LANGUAGE plpgsql`);
      await pool.query(`CREATE TRIGGER seller_crash_trg BEFORE ${event} ON ${table} FOR EACH ROW WHEN (${cond}) EXECUTE FUNCTION seller_crash_guard()`);
    };
    const drop = (table: string) => pool.query(`DROP TRIGGER IF EXISTS seller_crash_trg ON ${table}`);

    it('slip creation: the status flip fails after payout + items were inserted -> no slip, no items, settlements still PENDING_RECONCILE', async () => {
      const rows = await mkSettlements(['10.00', '20.00']);
      const before = await pool.getRepository(SellerPayout).count();
      await trigger('seller_settlements', 'UPDATE', `NEW.status = 'INCLUDED_IN_PAYOUT'`);
      try {
        expect(await code(repo.insertWithItems(slipInput(rows)))).toBe('RAW:P0001');
      } finally {
        await drop('seller_settlements');
      }
      expect(await pool.getRepository(SellerPayout).count()).toBe(before);
      expect(await pool.getRepository(SellerPayoutItem).countBy({ settlementId: rows[0].id })).toBe(0);
      expect(await statusOf(rows.map((r) => r.id))).toEqual(['PENDING_RECONCILE', 'PENDING_RECONCILE']);
    });

    it('approve: the settlement update fails after the slip was marked COMPLETED -> slip still PENDING, settlements INCLUDED', async () => {
      const rows = await mkSettlements(['10.00', '20.00']);
      const slip = await repo.insertWithItems(slipInput(rows));
      await trigger('seller_settlements', 'UPDATE', `NEW.status = 'PAID_OUT'`);
      try {
        expect(await code(repo.approvePending(slip.id, superAdmin.id))).toBe('RAW:P0001');
      } finally {
        await drop('seller_settlements');
      }
      const row = await pool.getRepository(SellerPayout).findOneByOrFail({ id: slip.id });
      expect(row.status).toBe(PayoutStatus.PENDING);
      expect(row.completedAt).toBeNull();
      expect(await statusOf(rows.map((r) => r.id))).toEqual(['INCLUDED_IN_PAYOUT', 'INCLUDED_IN_PAYOUT']);
      await repo.approvePending(slip.id, superAdmin.id); // and it still works afterwards, once
      expect(await statusOf(rows.map((r) => r.id))).toEqual(['PAID_OUT', 'PAID_OUT']);
    });

    it('reject: the settlement restore fails after the items were deleted -> slip PENDING, items intact', async () => {
      const rows = await mkSettlements(['10.00']);
      const slip = await repo.insertWithItems(slipInput(rows));
      await trigger('seller_settlements', 'UPDATE', `NEW.status = 'PENDING_RECONCILE'`);
      try {
        expect(await code(repo.rejectPending(slip.id, superAdmin.id, 'no'))).toBe('RAW:P0001');
      } finally {
        await drop('seller_settlements');
      }
      expect((await pool.getRepository(SellerPayout).findOneByOrFail({ id: slip.id })).status).toBe(PayoutStatus.PENDING);
      expect(await pool.getRepository(SellerPayoutItem).countBy({ payoutId: slip.id })).toBe(1);
      expect(await statusOf(rows.map((r) => r.id))).toEqual(['INCLUDED_IN_PAYOUT']);
    });
  });
});
