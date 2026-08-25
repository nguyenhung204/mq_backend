import { NotificationTargetType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { userMatchesTargets } from './notification-target.util';

describe('userMatchesTargets', () => {
  const admin = {
    id: 'u1',
    roles: [UserRole.ADMIN],
    shopId: null,
  };
  const shopCs = {
    id: 'u2',
    roles: [UserRole.CS],
    shopId: 'shop-1',
  };

  it('matches ROLE, USER, and ALL', () => {
    expect(
      userMatchesTargets(admin, [
        { targetType: NotificationTargetType.ROLE, targetValue: 'ADMIN', shopId: null },
      ]),
    ).toBe(true);
    expect(
      userMatchesTargets(admin, [
        { targetType: NotificationTargetType.USER, targetValue: 'u1', shopId: null },
      ]),
    ).toBe(true);
    expect(
      userMatchesTargets(admin, [
        { targetType: NotificationTargetType.USER, targetValue: 'other', shopId: null },
      ]),
    ).toBe(false);
    expect(
      userMatchesTargets(admin, [
        { targetType: NotificationTargetType.ALL, targetValue: null, shopId: null },
      ]),
    ).toBe(true);
  });

  it('matches SHOP_ROLE only for the same shop', () => {
    expect(
      userMatchesTargets(shopCs, [
        {
          targetType: NotificationTargetType.SHOP_ROLE,
          targetValue: 'CS',
          shopId: 'shop-1',
        },
      ]),
    ).toBe(true);
    expect(
      userMatchesTargets(shopCs, [
        {
          targetType: NotificationTargetType.SHOP_ROLE,
          targetValue: 'CS',
          shopId: 'shop-other',
        },
      ]),
    ).toBe(false);
    expect(
      userMatchesTargets(admin, [
        {
          targetType: NotificationTargetType.SHOP_ROLE,
          targetValue: 'CS',
          shopId: 'shop-1',
        },
      ]),
    ).toBe(false);
  });
});
