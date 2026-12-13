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
import { Logger } from '@nestjs/common';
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
      { getRateTable: async () => new Map([[1, { team: 0, referral: 0.05 }], [6, { team: 0, referral: 0.1 }]]) } as never,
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
    jest.clearAllMocks();
    await ds.query(`TRUNCATE ${ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ')} RESTART IDENTITY CASCADE`);
  });

  /** referrer (rank 1, 5%) invited the buyer, who has one eligible order of 2,000. */
  async function world(referrerRole = UserRole.SELLER, o: { rank?: number; subtotal?: string } = {}) {
    const [referrer, buyer, orderId] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, role, ref] of [[referrer, referrerRole, null], [buyer, UserRole.BUYER, referrer]] as const) {
      await ds.getRepository(User).insert({
        id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [role], mlmRank: ref ? 1 : o.rank ?? 1, referrerId: ref, regionCode: 'TW',
      } as never);
    }
    await ds.getRepository(Order).insert({
      id: orderId, code: orderId.slice(0, 8), regionCode: 'TW', buyerId: buyer, shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: o.subtotal ?? '2000.00', shippingFee: '0.00', total: o.subtotal ?? '2000.00', currency: 'TWD',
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
  it('BUG-018: the event and the retry cron writing the same referral at once: one payment, no failure sent to staff', async () => {
    const { referrer, payload } = await world();
    const repo = ds.getRepository(CommissionLedger);
    // the event's existence check runs before the cron commits: it sees no row and loses the insert
    const read = repo.findOne.bind(repo);
    let fooled = false;
    jest.spyOn(repo, 'findOne').mockImplementation(async (opts: any) => {
      if (!fooled && opts?.where?.idempotencyKey === `REFERRAL:${payload.orderId}`) {
        fooled = true;
        await listener.retryMissed();
        return null;
      }
      return read(opts);
    });
    await listener.handle(payload);
    expect(fooled).toBe(true);
    expect(await paid()).toEqual([{ user: referrer, pay: '100.00' }]);
    expect(noop.toPayoutStaff).not.toHaveBeenCalled();
    expect(noop.error).not.toHaveBeenCalled();
    const balance = await ds.query(`SELECT available_balance::text AS b FROM wallets WHERE user_id = $1`, [referrer]);
    expect(balance).toEqual([{ b: '100.00' }]);
  });

  it('BUG-018: event and cron really at the same time, 15 rounds: always one row, never a failure notice', async () => {
    for (let round = 0; round < 15; round++) {
      await ds.query(`TRUNCATE ${ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ')} RESTART IDENTITY CASCADE`);
      jest.clearAllMocks();
      const { referrer, payload } = await world();
      await Promise.all([listener.handle(payload), listener.retryMissed()]);
      expect({ round, rows: await paid(), staff: noop.toPayoutStaff.mock.calls.length }).toEqual({
        round,
        rows: [{ user: referrer, pay: '100.00' }],
        staff: 0,
      });
    }
  });

  it('BUG-019: 29,819.97 x 10% = 2,981.997 pays 2,981 TWD (cut, never rounded up to 2,982)', async () => {
    const { referrer, payload } = await world(UserRole.SELLER, { rank: 6, subtotal: '29819.97' });
    await listener.handle(payload);
    expect(await paid()).toEqual([{ user: referrer, pay: '2981.00' }]);
  });

  it('BUG-002: every retry run writes one warn line with what it found (the server keeps LOG_LEVEL=warn)', async () => {
    const log = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await world();
    await listener.retryMissed();
    await listener.retryMissed();
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      'referral retry run: found=1 done=1 failed=0',
      'referral retry run: found=0 done=0 failed=0',
    ]);
  });
});
