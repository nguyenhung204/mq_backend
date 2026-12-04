import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { CommissionType } from '../../common/constants/commission.constants';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { AccountingExportService } from '../accounting-export/accounting-export.service';
import { InMemoryExportLimiter } from '../accounting-export/export-limiter';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionReportService } from './commission-report.service';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { GlobalFundSettlement, SettlementBatch } from './entities/settlement-batch.entity';
import { wallClockSettlement } from './settlement-time';

const RUN_DB = Boolean(process.env.TEST_DB_URL);

/** MQ-03 acceptance: 5% of 1,999 = 99.95 -> the member gets 99, 0.95 is the company's; paid + difference = formula. */
(RUN_DB ? describe : describe.skip)('MQ-03 whole-unit payouts (real DB)', () => {
  let ds: DataSource;
  let svc: CommissionLedgerService;
  let report: CommissionReportService;
  let exporter: AccountingExportService;
  let rate = 1;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const noop = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), toUser: jest.fn(), toPayoutStaff: jest.fn() };

  beforeAll(async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    ds = await openScratchDb('t_mq03', {
      entities: [CommissionBaseOrder, CommissionLedger, MonthlyVolumeSnapshot, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, User, GlobalFundSettlement, QuarterlyFxLock, SettlementBatch],
      synchronize: true,
    });
    svc = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      noop as never,
      noop as never,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: rate } }) } as never,
      { getPointUsdValue: async () => 1 } as never,
    );
    report = new CommissionReportService(
      ds.getRepository(Order),
      ds.getRepository(User),
      ds.getRepository(CommissionLedger),
      ds.getRepository(GlobalFundSettlement),
      ds.getRepository(QuarterlyFxLock),
      { getGlobalFundPercent: async () => 0.02 } as never,
      { getGlobalFundTiers: async () => [], getRateTable: async () => new Map() } as never,
      { get: async () => false } as never,
    );
    exporter = new AccountingExportService(ds, noop as never, { get: async () => null } as never, new InMemoryExportLimiter());
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_mq03');
  });

  const eligible = new Date(Date.now() - 3_600_000);
  const wc = wallClockSettlement(eligible);
  const month = `${wc.y}-${String(wc.m).padStart(2, '0')}`;

  const order = async (subtotal: string) => {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id, code: `O${id.slice(0, 8)}`, buyerId: randomUUID(), shopId: randomUUID(), status: 'DELIVERED',
      subtotal, shippingFee: '0.00', total: subtotal, paymentMethod: 'BANK_TRANSFER',
      shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' }, salesEligibleAt: eligible,
    } as never);
    return id;
  };
  const referral = async (user: string, subtotal: string, formula: number) => {
    const o = await order(subtotal);
    const row = await svc.creditIdempotent({
      type: CommissionType.REFERRAL, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: formula, baseAmount: subtotal,
      ratePercent: 5, idempotencyKey: `REFERRAL:${o}`, sourceOrderId: o,
    });
    return { o, row };
  };
  const csv = async () => {
    const { chunks } = await exporter.open(
      exporter.commissionLedgerPlan({ from: new Date('2000-01-01'), to: new Date('2100-01-01') }, {}),
      { id: randomUUID() } as never,
    );
    let text = '';
    for await (const c of chunks) text += c;
    const lines = text.slice(1).trimEnd().split('\r\n').map((l) => l.split(','));
    const col = (l: string[], n: string) => l[lines[0].indexOf(n)];
    return { total: lines.find((l) => l[0].includes('khoản thu từ tính toán chênh lệch'))!, col };
  };

  it('99.95 is paid as 99; the 0.95 is in the report and the CSV; a bonus under one point is all difference; refund takes back exactly 99', async () => {
    const user = randomUUID();
    const a = await referral(user, '1999.00', 99.95);
    expect(a.row.payoutAmount).toBe('99.00');
    rate = 0.031; // 1 point = 32.26 TWD: 20 TWD is under one point, 99.95 TWD -> 99 TWD -> 3.069 points -> 3
    const b = await referral(user, '400.00', 20);
    expect([b.row.status, b.row.payoutAmount]).toEqual(['VOID', '0.00']);
    const c = await referral(user, '1999.00', 99.95);
    expect(c.row.payoutAmount).toBe('99.00');
    rate = 1;

    const txs = await ds.getRepository(WalletTransaction).find();
    expect(txs.map((t) => t.amount).sort()).toEqual(['3.00', '99.00']);

    // paid 99 + 0 + 99 TWD, difference 0.95 + 20 + 0.95 = formula 99.95 + 20 + 99.95
    const r = await report.getCommissionReport(month);
    expect(r.roundingDifference).toEqual({ twd: '21.90', points: '0.06' });
    expect(Number(r.grandTotalPayout) + Number(r.roundingDifference.twd)).toBeCloseTo(99.95 + 20 + 99.95, 2);
    const { total, col } = await csv();
    expect([col(total, 'diff_twd'), col(total, 'diff_points')]).toEqual(['21.90', '0.06']);

    await ds.query(`UPDATE orders SET status = 'REFUNDED' WHERE id = $1`, [a.o]);
    await svc.reconcileRefundForOrder(a.o);
    const [w] = await ds.getRepository(Wallet).find();
    expect(w.availableBalance).toBe('3.00'); // exactly the 99 of order a went back
    // a refunded bonus takes its difference with it
    expect((await report.getCommissionReport(month)).roundingDifference.twd).toBe('20.95');
  });

  it('refunding one order of a shared TEAM row cuts TWD even when it takes no whole point: kept for the export, not shown to the member', async () => {
    rate = 0.031;
    const user = randomUUID();
    const o = await order('400.00');
    // 100 TWD = 3 points; this order is 400 of the 2,000 base: 20 TWD, 0.6 point -> no whole point yet
    const buyer = (await ds.getRepository(Order).findOneByOrFail({ id: o })).buyerId;
    const row = await svc.creditIdempotent({
      type: CommissionType.TEAM, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: 100, baseAmount: 2000, ratePercent: 5,
      idempotencyKey: `TEAM:${month}:${user}`, periodYearMonth: month, branchRootUserId: buyer, meta: { leafUserId: buyer },
    });
    await ds.query(`UPDATE orders SET status = 'REFUNDED', sales_eligible_before_refund_at = sales_eligible_at, sales_eligible_at = NULL WHERE id = $1`, [o]);
    await ds.getRepository(OrderStatusHistory).insert({ orderId: o, fromStatus: 'DELIVERED', toStatus: 'REFUNDED', createdAt: new Date(Date.now() + 3_600_000) } as never);
    await svc.reconcileRefundForOrder(o);
    rate = 1;
    const all = await ds.getRepository(CommissionLedger).findBy({ beneficiaryUserId: user });
    expect(all.map((r) => r.payoutAmount).sort()).toEqual(['20.00', '80.00']);
    expect((await svc.listForUser(user, { page: 1, pageSize: 20 })).items.map((r) => r.id)).toEqual([row.id]);
  });
});
