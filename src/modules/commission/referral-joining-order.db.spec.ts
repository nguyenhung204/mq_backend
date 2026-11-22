import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { PaymentMethod } from '../../common/constants/payment-method';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { ReferralCommissionListener } from './referral-commission.listener';

/** Review round 3 N4: ensureJoiningOrder wrote a stale Order / User back whole (REFUNDED reverted to DELIVERED). */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)(
  'ReferralCommissionListener.ensureJoiningOrder (real DB)',
  () => {
    jest.setTimeout(60000);
    let ds: DataSource;
    let listener: ReferralCommissionListener;
    const U = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

    beforeAll(async () => {
      ds = await openScratchDb('t_joining', {
        entities: [Order, User],
        synchronize: true,
      });
      listener = new ReferralCommissionListener(
        ds.getRepository(Order),
        ds.getRepository(User),
        {} as never,
        {} as never,
        {} as never,
        { info: jest.fn(), error: jest.fn() } as never,
        {} as never,
        { emit: jest.fn() } as never,
      );
    });
    afterAll(async () => {
      await dropScratchDb(ds, 't_joining');
    });

    async function setup(n: number, isJoining: boolean) {
      await ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,$2,'x','Before','BUYER')`,
        [U(n), `j${n}@x.io`],
      );
      await ds.getRepository(Order).insert({
        regionCode: 'TW',
        id: U(1000 + n),
        code: `J${n}`,
        buyerId: U(n),
        shopId: U(2),
        status: 'DELIVERED',
        subtotal: '10.00',
        shippingFee: '0.00',
        total: '10.00',
        currency: 'TWD',
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        shippingAddress: { fullName: 'a' },
        isJoining,
      } as never);
      const order = await ds
        .getRepository(Order)
        .findOneByOrFail({ id: U(1000 + n) });
      const buyer = await ds.getRepository(User).findOneByOrFail({ id: U(n) });
      return { order, buyer };
    }
    const ensure = (b: User, o: Order) =>
      (
        listener as unknown as {
          ensureJoiningOrder(b: User, o: Order): Promise<boolean>;
        }
      ).ensureJoiningOrder(b, o);

    it('marks the joining order without writing the stale status back; the user keeps concurrent changes', async () => {
      const { order, buyer } = await setup(1, false); // stale copies: DELIVERED / 'Before'
      await ds.query(`UPDATE orders SET status = 'REFUNDED' WHERE id = $1`, [
        order.id,
      ]);
      await ds.query(
        `UPDATE users SET full_name = 'Changed meanwhile' WHERE id = $1`,
        [buyer.id],
      );
      expect(await ensure(buyer, order)).toBe(true);
      expect(
        (
          await ds.query(
            'SELECT status, is_joining FROM orders WHERE id = $1',
            [order.id],
          )
        )[0],
      ).toEqual({ status: 'REFUNDED', is_joining: true });
      expect(
        (
          await ds.query(
            'SELECT joining_order_id, full_name FROM users WHERE id = $1',
            [buyer.id],
          )
        )[0],
      ).toEqual({ joining_order_id: order.id, full_name: 'Changed meanwhile' });
    });

    it('when the order is already flagged joining, only joining_order_id is set (and only while unset)', async () => {
      const { order, buyer } = await setup(2, true);
      await ds.query(
        `UPDATE users SET full_name = 'Changed meanwhile' WHERE id = $1`,
        [buyer.id],
      );
      expect(await ensure(buyer, order)).toBe(true);
      expect(
        (
          await ds.query(
            'SELECT joining_order_id, full_name FROM users WHERE id = $1',
            [buyer.id],
          )
        )[0],
      ).toEqual({ joining_order_id: order.id, full_name: 'Changed meanwhile' });
      // someone else already set another joining order: not overwritten
      await ds.query(`UPDATE users SET joining_order_id = $2 WHERE id = $1`, [
        buyer.id,
        U(999),
      ]);
      const stale = await ds
        .getRepository(User)
        .findOneByOrFail({ id: buyer.id });
      stale.joiningOrderId = null;
      await ensure(stale, order);
      expect(
        (
          await ds.query('SELECT joining_order_id FROM users WHERE id = $1', [
            buyer.id,
          ])
        )[0].joining_order_id,
      ).toBe(U(999));
    });
  },
);
