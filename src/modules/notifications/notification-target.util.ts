import { NotificationTargetType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { NotificationTarget } from './entities/notification-target.entity';

export type InboxUser = {
  id: string;
  roles: UserRole[];
  shopId: string | null;
};

export function userMatchesTargets(
  user: InboxUser,
  targets: Array<
    Pick<NotificationTarget, 'targetType' | 'targetValue' | 'shopId'>
  >,
): boolean {
  return targets.some((t) => targetMatchesUser(user, t));
}

export function targetMatchesUser(
  user: InboxUser,
  t: Pick<NotificationTarget, 'targetType' | 'targetValue' | 'shopId'>,
): boolean {
  if (t.targetType === NotificationTargetType.ALL) return true;
  if (t.targetType === NotificationTargetType.USER) {
    return t.targetValue === user.id;
  }
  if (t.targetType === NotificationTargetType.ROLE) {
    return Boolean(t.targetValue && user.roles.includes(t.targetValue as UserRole));
  }
  if (t.targetType === NotificationTargetType.SHOP_ROLE) {
    return (
      Boolean(user.shopId) &&
      user.shopId === t.shopId &&
      Boolean(t.targetValue) &&
      user.roles.includes(t.targetValue as UserRole)
    );
  }
  return false;
}
