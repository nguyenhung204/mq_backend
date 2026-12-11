import { NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ReferralCommissionListener } from './referral-commission.listener';

describe('ReferralCommissionListener notifications', () => {
  const orders = { findOne: jest.fn(), query: jest.fn() };
  const userRepo = { save: jest.fn(), update: jest.fn() };
  const users = { findById: jest.fn() };
  const commissions = { creditIdempotent: jest.fn() };
  const rankConfig = { getRateTable: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const events = { emit: jest.fn() };

  const listener = new ReferralCommissionListener(
    orders as never,
    userRepo as never,
    users as never,
    commissions as never,
    rankConfig as never,
    audit as never,
    notify as never,
    events as never,
  );

  const order = {
    id: 'order-1',
    buyerId: 'buyer-1',
    subtotal: 5000,
    isJoining: true,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    orders.findOne.mockResolvedValue(order);
  });

  it('notifies the referrer when referral is skipped because they are not a seller', async () => {
    users.findById.mockImplementation(async (id: string) => {
      if (id === 'buyer-1') {
        return { id: 'buyer-1', referrerId: 'ref-1', joiningOrderId: null };
      }
      return {
        id: 'ref-1',
        status: UserStatus.ACTIVE,
        roles: [UserRole.BUYER],
      };
    });

    await listener.handle({
      orderId: 'order-1',
      buyerId: 'buyer-1',
      shopId: 'shop-1',
      subtotal: '5000',
    });

    expect(notify.toUser).toHaveBeenCalledWith(
      'ref-1',
      'Commission not credited',
      expect.stringContaining('seller'),
      NotificationType.COMMISSION_REFERRAL_SKIPPED_NOT_SELLER,
      expect.objectContaining({ orderId: 'order-1', referrerId: 'ref-1' }),
    );
    expect(commissions.creditIdempotent).not.toHaveBeenCalled();
    expect(userRepo.save).not.toHaveBeenCalled();
  });

  it('does not notify when the referrer is a seller (credit path owns the notify)', async () => {
    users.findById.mockImplementation(async (id: string) => {
      if (id === 'buyer-1') {
        return { id: 'buyer-1', referrerId: 'ref-1', joiningOrderId: 'order-1' };
      }
      return {
        id: 'ref-1',
        status: UserStatus.ACTIVE,
        roles: [UserRole.SELLER],
        mlmRank: 0,
      };
    });
    rankConfig.getRateTable.mockResolvedValue(undefined);
    commissions.creditIdempotent.mockResolvedValue({});

    await listener.handle({
      orderId: 'order-1',
      buyerId: 'buyer-1',
      shopId: 'shop-1',
      subtotal: '5000',
    });

    expect(notify.toUser).not.toHaveBeenCalled();
    expect(commissions.creditIdempotent).toHaveBeenCalled();
  });

  describe('C4: orders of a sub-account (client Q3: pays like any referral, never blocked)', () => {
    const payload = { orderId: 'order-1', buyerId: 'buyer-1', shopId: 'shop-1', subtotal: '5000' };
    const seller = { id: 'ref-1', status: UserStatus.ACTIVE, roles: [UserRole.SELLER], mlmRank: 0 };
    const credit = async (buyer: Record<string, unknown>) => {
      users.findById.mockImplementation(async (id: string) => (id === 'buyer-1' ? buyer : seller));
      rankConfig.getRateTable.mockResolvedValue(undefined);
      commissions.creditIdempotent.mockResolvedValue({});
      await listener.handle(payload);
      expect(commissions.creditIdempotent).toHaveBeenCalledTimes(1);
      return commissions.creditIdempotent.mock.calls[0][0] as {
        payoutAmount: number;
        ratePercent: number;
        beneficiaryUserId: string;
        idempotencyKey: string;
        meta: Record<string, unknown>;
      };
    };

    it('credits the owner exactly as for a normal referee and only adds the selfDealing mark', async () => {
      const normal = await credit({ id: 'buyer-1', referrerId: 'ref-1', joiningOrderId: 'order-1' });
      commissions.creditIdempotent.mockClear();
      const sub = await credit({
        id: 'buyer-1',
        referrerId: 'ref-1',
        parentAccountId: 'ref-1',
        joiningOrderId: 'order-1',
      });
      // same money, same beneficiary, same idempotency key
      expect({ ...sub, meta: undefined }).toEqual({ ...normal, meta: undefined });
      expect(sub.beneficiaryUserId).toBe('ref-1');
      // only the extra mark differs
      const { selfDealing, selfDealingKind, ...rest } = sub.meta;
      expect(rest).toEqual(normal.meta);
      expect(selfDealing).toBe(true);
      expect(selfDealingKind).toBe('SUB_ACCOUNT_OWNER');
      expect(normal.meta).not.toHaveProperty('selfDealing');
    });

    it('announces the credited sub-account referral (for the wash-trading warning) only when one was really paid', async () => {
      await credit({ id: 'buyer-1', referrerId: 'ref-1', joiningOrderId: 'order-1' });
      expect(events.emit).not.toHaveBeenCalled(); // an ordinary referee: no announcement
      commissions.creditIdempotent.mockClear();
      await credit({ id: 'buyer-1', referrerId: 'ref-1', parentAccountId: 'ref-1', joiningOrderId: 'order-1' });
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(events.emit).toHaveBeenCalledWith('commission.referral.sub_account_owner', expect.objectContaining({ orderId: 'order-1', buyerId: 'buyer-1' }));
    });

    it('INV-S7: a LOCKED referrer is paid exactly like an ACTIVE one (unchanged behaviour), a PENDING_ACTIVATION one is not', async () => {
      const credit = async (status: UserStatus) => {
        commissions.creditIdempotent.mockClear();
        users.findById.mockImplementation(async (id: string) =>
          id === 'buyer-1'
            ? { id: 'buyer-1', referrerId: 'ref-1', joiningOrderId: 'order-1' }
            : { id: 'ref-1', status, roles: [UserRole.SELLER], mlmRank: 0 },
        );
        rankConfig.getRateTable.mockResolvedValue(undefined);
        commissions.creditIdempotent.mockResolvedValue({});
        await listener.handle(payload);
        return commissions.creditIdempotent.mock.calls.map((c) => c[0] as { payoutAmount: number; beneficiaryUserId: string; idempotencyKey: string });
      };
      const active = await credit(UserStatus.ACTIVE);
      const locked = await credit(UserStatus.LOCKED);
      expect(active).toHaveLength(1);
      expect(locked).toEqual(active); // same amount, beneficiary and idempotency key
      expect(await credit(UserStatus.PENDING_ACTIVATION)).toEqual([]);
    });

    it('an unclaimed (PENDING_ACTIVATION) referrer is never paid a REFERRAL, whatever its roles', async () => {
      users.findById.mockImplementation(async (id: string) =>
        id === 'buyer-1'
          ? { id: 'buyer-1', referrerId: 'ref-1', joiningOrderId: 'order-1' }
          : { id: 'ref-1', status: UserStatus.PENDING_ACTIVATION, roles: [UserRole.SELLER], mlmRank: 0 },
      );
      await listener.handle(payload);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('no credit (referrer is not a seller, order below the minimum) = no announcement, no flag', async () => {
      users.findById.mockImplementation(async (id: string) =>
        id === 'buyer-1'
          ? { id: 'buyer-1', referrerId: 'ref-1', parentAccountId: 'ref-1', joiningOrderId: 'order-1' }
          : { id: 'ref-1', status: UserStatus.ACTIVE, roles: [UserRole.BUYER] },
      );
      await listener.handle(payload);
      orders.findOne.mockResolvedValueOnce({ ...order, subtotal: 1500 });
      await listener.handle(payload);
      expect(commissions.creditIdempotent).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('no mark when the referrer is not the owner (an ordinary referee of the owner, or a user with another referrer)', async () => {
      const m = await credit({
        id: 'buyer-1',
        referrerId: 'ref-1',
        parentAccountId: 'someone-else',
        joiningOrderId: 'order-1',
      });
      expect(m.meta).not.toHaveProperty('selfDealing');
    });
  });
});
