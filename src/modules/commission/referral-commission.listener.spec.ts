import { NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ReferralCommissionListener } from './referral-commission.listener';

describe('ReferralCommissionListener notifications', () => {
  const orders = { findOne: jest.fn() };
  const userRepo = { save: jest.fn(), update: jest.fn() };
  const users = { findById: jest.fn() };
  const commissions = { creditIdempotent: jest.fn() };
  const rankConfig = { getRateTable: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };

  const listener = new ReferralCommissionListener(
    orders as never,
    userRepo as never,
    users as never,
    commissions as never,
    rankConfig as never,
    audit as never,
    notify as never,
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
});
