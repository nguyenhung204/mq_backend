import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { ReferralCheckedAt1724890000000 } from '../../database/migrations/1724890000000-ReferralCheckedAt';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { ReferralCommissionListener } from './referral-commission.listener';

/** BUG-002: the sales-eligible event fires once. A referral that failed there must be picked up again. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('referral retry (real DB)', () => {
  jest.setTimeout(60000);
  let ds: DataSource;
  let commissions: CommissionLedgerService;
  let listener: ReferralCommissionListener;
  const noop = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), toUser: jest.fn(), toPayoutStaff: jest.fn(), emit: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  beforeAll(async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    ds = await openScratchDb('t_ref_retry', {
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
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_ref_retry');
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    await ds.query(`TRUNCATE ${ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ')} RESTART IDENTITY CASCADE`);
  });

  /** referrer (rank 1, 5%) invited the buyer, who has one eligible order of 2,000. */
  async function world(referrerRole = UserRole.SELLER) {
    const [referrer, buyer, orderId] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, role, ref] of [[referrer, referrerRole, null], [buyer, UserRole.BUYER, referrer]] as const) {
      await ds.getRepository(User).insert({
        id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [role], mlmRank: 1, referrerId: ref, regionCode: 'TW',
      } as never);
    }
    await ds.getRepository(Order).insert({
      id: orderId, code: orderId.slice(0, 8), regionCode: 'TW', buyerId: buyer, shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: '2000.00', shippingFee: '0.00', total: '2000.00', currency: 'TWD',
      salesEligibleAt: new Date(), shippingAddress: { fullName: 'x' },
    } as never);
    const payload = { orderId, buyerId: buyer, shopId: randomUUID(), subtotal: '2000.00' };
    return { referrer, orderId, payload };
  }
  const paid = async () =>
    (await ds.query(`SELECT beneficiary_user_id AS user, payout_amount::text AS pay FROM commission_ledger WHERE type = 'REFERRAL'`)) as unknown[];

  it('a referral that failed on the event is paid by the retry, exactly once', async () => {
    const { referrer, payload } = await world();
    jest.spyOn(commissions, 'creditIdempotent').mockRejectedValueOnce(new Error('db blip'));
    await listener.handle(payload);
    expect(await paid()).toEqual([]);
    await listener.retryMissed();
    await listener.retryMissed();
    expect(await paid()).toEqual([{ user: referrer, pay: '100.00' }]);
  });

  it('an event that never ran (process stopped) is picked up too', async () => {
    const { referrer } = await world();
    await listener.retryMissed();
    expect(await paid()).toEqual([{ user: referrer, pay: '100.00' }]);
  });

  it('a referral skipped by the rules stays skipped, even if the referrer becomes a seller later', async () => {
    const { referrer, payload } = await world(UserRole.BUYER);
    await listener.handle(payload);
    await ds.getRepository(User).update(referrer, { roles: [UserRole.SELLER] });
    await listener.retryMissed();
    expect(await paid()).toEqual([]);
  });

  it('an order that always fails goes to the back of the queue: it never blocks the ones behind it', async () => {
    const stuck = await world();
    const fine = await world();
    await ds.query(`UPDATE orders SET sales_eligible_at = now() - interval '1 day' WHERE id = $1`, [stuck.orderId]);
    const real = commissions.creditIdempotent.bind(commissions);
    jest.spyOn(commissions, 'creditIdempotent').mockImplementation(async (input) => {
      if (input.sourceOrderId === stuck.orderId) throw new Error('always broken');
      return real(input);
    });
    await listener.retryMissed(1); // the older, broken one
    await listener.retryMissed(1); // now the other one gets its turn
    expect(await paid()).toEqual([{ user: fine.referrer, pay: '100.00' }]);
  });

  it('an order refunded in the meantime is not picked up', async () => {
    const { orderId } = await world();
    await ds.query(`UPDATE orders SET status = 'REFUNDED', sales_eligible_at = NULL WHERE id = $1`, [orderId]);
    await listener.retryMissed();
    expect(await paid()).toEqual([]);
  });

  it('the migration marks orders already eligible as done (no retroactive payment) and can run twice', async () => {
    const { orderId } = await world();
    const runner = ds.createQueryRunner();
    try {
      await runner.query('ALTER TABLE orders DROP COLUMN referral_checked_at');
      await new ReferralCheckedAt1724890000000().up(runner);
      await new ReferralCheckedAt1724890000000().up(runner);
    } finally {
      await runner.release();
    }
    expect((await ds.query('SELECT referral_checked_at IS NOT NULL AS done FROM orders WHERE id = $1', [orderId]))[0].done).toBe(true);
    await listener.retryMissed();
    expect(await paid()).toEqual([]);
  });
});
