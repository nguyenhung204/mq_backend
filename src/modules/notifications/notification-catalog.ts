import {
  NotificationCategory,
  NotificationMode,
  NotificationType,
} from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';

export type CatalogActor =
  | 'userId'
  | 'buyerId'
  | 'shopOwner'
  | 'createdByUserId'
  | 'approvedByUserId';

export type CatalogAudience =
  | { kind: 'actor'; actor: CatalogActor }
  | { kind: 'roles'; roles: readonly UserRole[] }
  | { kind: 'shopRole'; roles: readonly UserRole[] }
  | { kind: 'extraUserIds' }
  | { kind: 'all' };

export type CatalogSource =
  | 'users'
  | 'auth'
  | 'shops'
  | 'products'
  | 'orders'
  | 'rma'
  | 'reviews'
  | 'promotions'
  | 'wallet'
  | 'inventory'
  | 'commission'
  | 'mlm'
  | 'admin';

export interface NotificationCatalogEntry {
  mode: NotificationMode;
  category: NotificationCategory;
  source: CatalogSource;
  audience: readonly CatalogAudience[];
  requiredMeta?: readonly string[];
  title: string;
  body: string;
  excludeActor?: boolean;
  allowedSendTargets?: ReadonlyArray<'ALL' | 'ROLE' | 'USER'>;
}

const PLATFORM_OPS: CatalogAudience = {
  kind: 'roles',
  roles: [UserRole.ADMIN, UserRole.SUPER_ADMIN],
};
const PLATFORM_SUPPORT: CatalogAudience = {
  kind: 'roles',
  roles: [UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CS],
};
const PAYOUT_OPS: CatalogAudience = {
  kind: 'roles',
  roles: [UserRole.ACCOUNTANT, UserRole.ADMIN, UserRole.SUPER_ADMIN],
};
const SHOP_CS: CatalogAudience = { kind: 'shopRole', roles: [UserRole.CS] };
const SHOP_WAREHOUSE: CatalogAudience = {
  kind: 'shopRole',
  roles: [UserRole.WAREHOUSE],
};
const SHOP_INVENTORY: CatalogAudience = {
  kind: 'shopRole',
  roles: [UserRole.WAREHOUSE, UserRole.SELLER],
};
const USER: CatalogAudience = { kind: 'actor', actor: 'userId' };
const BUYER: CatalogAudience = { kind: 'actor', actor: 'buyerId' };
const OWNER: CatalogAudience = { kind: 'actor', actor: 'shopOwner' };
const CREATED: CatalogAudience = { kind: 'actor', actor: 'createdByUserId' };
const APPROVED: CatalogAudience = { kind: 'actor', actor: 'approvedByUserId' };

function sys(
  category: NotificationCategory,
  source: CatalogSource,
  audience: readonly CatalogAudience[],
  title: string,
  body: string,
  extra?: Partial<NotificationCatalogEntry>,
): NotificationCatalogEntry {
  return {
    mode: 'system',
    category,
    source,
    audience,
    title,
    body,
    ...extra,
  };
}

export const NOTIFICATION_CATALOG: Record<
  NotificationType,
  NotificationCatalogEntry
> = {
  [NotificationType.GENERIC]: {
    mode: 'broadcast',
    category: 'system',
    source: 'admin',
    audience: [],
    title: 'General notice',
    body: 'Admin-composed message. Recipients (everyone, roles, or specific users) are chosen at send time.',
    allowedSendTargets: ['ALL', 'ROLE', 'USER'],
  },
  [NotificationType.ADMIN_BROADCAST]: {
    mode: 'broadcast',
    category: 'system',
    source: 'admin',
    audience: [],
    title: 'Admin broadcast',
    body: 'Broadcast from platform admin. Recipients are chosen at send time.',
    allowedSendTargets: ['ALL', 'ROLE', 'USER'],
  },
  [NotificationType.SYSTEM_ANNOUNCEMENT]: {
    mode: 'broadcast',
    category: 'system',
    source: 'admin',
    audience: [],
    title: 'System announcement',
    body: 'Platform announcement. Recipients are chosen at send time.',
    allowedSendTargets: ['ALL', 'ROLE', 'USER'],
  },
  [NotificationType.SYSTEM_MAINTENANCE]: {
    mode: 'broadcast',
    category: 'system',
    source: 'admin',
    audience: [],
    title: 'Scheduled maintenance',
    body: 'Maintenance notice. Recipients are chosen at send time.',
    allowedSendTargets: ['ALL', 'ROLE', 'USER'],
  },

  [NotificationType.ACCOUNT_LOCKED]: sys(
    'account',
    'users',
    [USER],
    'Account locked',
    'Your account has been locked.',
  ),
  [NotificationType.ACCOUNT_UNLOCKED]: sys(
    'account',
    'users',
    [USER],
    'Account unlocked',
    'Your account is active again.',
  ),
  [NotificationType.ACCOUNT_DELETED]: sys(
    'account',
    'users',
    [USER],
    'Account deleted',
    'Your account has been deleted.',
  ),
  [NotificationType.STAFF_ROLE_ASSIGNED]: sys(
    'account',
    'users',
    [USER],
    'Staff role updated',
    'Your staff role has been updated.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.PLATFORM_ADMIN_ACCOUNT]: sys(
    'account',
    'users',
    [USER],
    'Platform admin account',
    'Your platform admin account is ready.',
  ),
  [NotificationType.DSAR_REQUEST_NEW]: sys(
    'account',
    'users',
    [PLATFORM_OPS],
    'New data erasure request',
    'A new DSAR request needs review.',
  ),
  [NotificationType.REFERRAL_DOWNLINE_JOINED]: sys(
    'mlm',
    'auth',
    [USER],
    'New referral joined',
    'Someone joined using your referral link.',
  ),

  [NotificationType.SHOP_APPLICATION_NEW]: sys(
    'shop',
    'shops',
    [PLATFORM_OPS],
    'New shop application',
    'A shop application is pending review.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SHOP_APPROVED]: sys(
    'shop',
    'shops',
    [OWNER],
    'Shop approved',
    'Your shop application was approved.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SHOP_REJECTED]: sys(
    'shop',
    'shops',
    [OWNER],
    'Shop rejected',
    'Your shop application was rejected.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SHOP_SUSPENDED]: sys(
    'shop',
    'shops',
    [OWNER],
    'Shop suspended',
    'Your shop has been suspended.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SHOP_REINSTATED]: sys(
    'shop',
    'shops',
    [OWNER],
    'Shop reinstated',
    'Your shop is active again.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SHOP_BANK_INFO_SETUP]: sys(
    'shop',
    'shops',
    [OWNER],
    'Set up your bank account',
    'Please add bank info so buyers can transfer payment.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SHOP_BANK_INFO_REMINDER]: sys(
    'shop',
    'shops',
    [OWNER],
    'Bank info required',
    'Update shop bank info so buyers can pay you off-platform.',
    { requiredMeta: ['shopId'] },
  ),
  [NotificationType.SELLER_PAYOUT_COMPLETED]: sys(
    'shop',
    'shops',
    [OWNER],
    'Shop reconciliation recorded',
    'Shop reconciliation was marked complete.',
  ),
  [NotificationType.SELLER_PAYOUT_REJECTED]: sys(
    'shop',
    'shops',
    [OWNER],
    'Shop reconciliation rejected',
    'Your shop reconciliation was rejected.',
  ),

  [NotificationType.PRODUCT_APPROVED]: sys(
    'product',
    'products',
    [OWNER],
    'Product approved',
    'Your product is approved and visible to buyers.',
  ),
  [NotificationType.PRODUCT_REJECTED]: sys(
    'product',
    'products',
    [OWNER],
    'Product rejected',
    'Your product was rejected.',
  ),
  [NotificationType.PRODUCT_HIDDEN]: sys(
    'product',
    'products',
    [OWNER],
    'Product hidden',
    'Your product was hidden.',
  ),

  [NotificationType.ORDER_STATUS_UPDATED]: sys(
    'order',
    'orders',
    [BUYER],
    'Order status updated',
    'Your order status changed.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_NEW]: sys(
    'order',
    'orders',
    [OWNER],
    'New order',
    'You have a new order.',
    { requiredMeta: ['orderId', 'shopId'] },
  ),
  [NotificationType.ORDER_CANCELLED]: sys(
    'order',
    'orders',
    [BUYER, OWNER],
    'Order cancelled',
    'An order was cancelled.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_CREATED_BY_ADMIN]: sys(
    'order',
    'orders',
    [BUYER],
    'Order created',
    'An order was created for you.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_CREATED_PAYMENT_NEEDED]: sys(
    'order',
    'orders',
    [BUYER],
    'Payment needed',
    'Please complete payment for your order.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_PAYMENT_PROOF_UPLOADED]: sys(
    'order',
    'orders',
    [OWNER],
    'Payment proof uploaded',
    'A buyer uploaded a payment proof.',
    { requiredMeta: ['orderId', 'shopId'] },
  ),
  [NotificationType.ORDER_PAYMENT_CONFIRMED]: sys(
    'order',
    'orders',
    [BUYER, OWNER],
    'Payment confirmed',
    'Order payment was confirmed.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_PAYMENT_REJECTED]: sys(
    'order',
    'orders',
    [BUYER],
    'Payment rejected',
    'Your payment proof was rejected.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_PAYMENT_ESCALATED]: sys(
    'order',
    'orders',
    [PLATFORM_SUPPORT, BUYER],
    'Payment escalated',
    'An order payment needs review.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_STALE_BILL_REMINDER]: sys(
    'order',
    'orders',
    [OWNER],
    'Payment proof waiting for you',
    'An order has a payment proof that still needs your review.',
    { requiredMeta: ['orderId', 'shopId'] },
  ),
  [NotificationType.ORDER_PAYMENT_DISPUTED]: sys(
    'order',
    'orders',
    [PLATFORM_SUPPORT, BUYER],
    'Payment disputed',
    'A buyer disputed a payment rejection.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_PROOF_RETENTION_WARNING]: sys(
    'order',
    'orders',
    [BUYER, OWNER],
    'Proof files expiring',
    'Order proof files will be deleted soon.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_PROOF_PURGED]: sys(
    'order',
    'orders',
    [BUYER, OWNER],
    'Proof files deleted',
    'Order proof files reached the retention limit and were deleted.',
    { requiredMeta: ['orderId'] },
  ),
  [NotificationType.ORDER_FULFILLMENT_ESCALATED]: sys(
    'order',
    'orders',
    [OWNER, PLATFORM_SUPPORT],
    'Fulfillment escalation',
    'An order fulfillment issue needs review.',
    { requiredMeta: ['orderId', 'shopId'] },
  ),

  [NotificationType.RMA_NEW]: sys(
    'rma',
    'rma',
    [OWNER, SHOP_CS],
    'New RMA request',
    'A buyer opened an RMA.',
    { requiredMeta: ['orderId', 'shopId', 'rmaId'], excludeActor: true },
  ),
  [NotificationType.RMA_APPROVED]: sys(
    'rma',
    'rma',
    [BUYER],
    'RMA approved',
    'Your RMA was approved.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_REJECTED]: sys(
    'rma',
    'rma',
    [BUYER],
    'RMA rejected',
    'Your RMA was rejected.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_REFUND_COMPLETED]: sys(
    'rma',
    'rma',
    [BUYER],
    'RMA refund completed',
    'Your RMA refund is complete.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_APPROVED_EXTERNAL_REFUND]: sys(
    'rma',
    'rma',
    [PAYOUT_OPS],
    'RMA approved — external refund',
    'An RMA needs an external bank refund.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_RETURN_SHIPPED]: sys(
    'rma',
    'rma',
    [OWNER],
    'Return shipped',
    'The buyer shipped an RMA return.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_RETURN_RECEIVED]: sys(
    'rma',
    'rma',
    [BUYER],
    'Return received',
    'The seller received your return.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_RETURN_REJECTED]: sys(
    'rma',
    'rma',
    [BUYER],
    'Return rejected',
    'The seller rejected your return.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_DISPUTED]: sys(
    'rma',
    'rma',
    [PLATFORM_SUPPORT, OWNER, BUYER],
    'RMA disputed',
    'An RMA is in dispute.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_REFUND_PENDING]: sys(
    'rma',
    'rma',
    [BUYER, OWNER],
    'Refund pending',
    'Your RMA refund is pending.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.REFUND_CASE_OPENED]: sys(
    'rma',
    'rma',
    [OWNER],
    'Refund to transfer',
    'A refund is owed to a buyer. Transfer it outside the app and mark it paid.',
    { requiredMeta: ['refundCaseId', 'shopId'] },
  ),
  [NotificationType.REFUND_CASE_MARKED_PAID]: sys(
    'rma',
    'rma',
    [BUYER],
    'Refund transferred',
    'The seller marked your refund as transferred. Please confirm when you receive it.',
    { requiredMeta: ['refundCaseId'] },
  ),
  [NotificationType.REFUND_CASE_DISPUTED]: sys(
    'rma',
    'rma',
    [PLATFORM_OPS],
    'Refund not received',
    'A buyer reports that a refund marked as transferred did not arrive.',
    { requiredMeta: ['refundCaseId'] },
  ),
  [NotificationType.RMA_REFUND_SENT]: sys(
    'rma',
    'rma',
    [BUYER],
    'Refund sent',
    'The seller marked the RMA refund as sent.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_GOODS_RETURN_PENDING]: sys(
    'rma',
    'rma',
    [BUYER, OWNER],
    'Goods return pending',
    'Goods are being returned to the buyer.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_GOODS_RETURN_SHIPPED]: sys(
    'rma',
    'rma',
    [BUYER, OWNER],
    'Goods return shipped',
    'Replacement / return goods were shipped.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_GOODS_RETURN_ISSUE]: sys(
    'rma',
    'rma',
    [PLATFORM_SUPPORT, OWNER],
    'Goods return issue',
    'There is an issue with an RMA goods return.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_CLOSED]: sys(
    'rma',
    'rma',
    [BUYER, OWNER],
    'RMA closed',
    'The RMA was closed.',
    { requiredMeta: ['rmaId'] },
  ),
  [NotificationType.RMA_ESCALATED]: sys(
    'rma',
    'rma',
    [PLATFORM_SUPPORT, OWNER],
    'RMA escalated',
    'An RMA was escalated.',
    { requiredMeta: ['rmaId'] },
  ),

  [NotificationType.REVIEW_NEW]: sys(
    'review',
    'reviews',
    [OWNER],
    'New review',
    'Your shop received a new review.',
  ),
  [NotificationType.REVIEW_SELLER_REPLIED]: sys(
    'review',
    'reviews',
    [USER],
    'Seller replied',
    'The seller replied to your review.',
  ),
  [NotificationType.REVIEW_HIDDEN]: sys(
    'review',
    'reviews',
    [USER],
    'Review hidden',
    'A review was hidden.',
  ),
  [NotificationType.REVIEW_UNHIDDEN]: sys(
    'review',
    'reviews',
    [USER],
    'Review unhidden',
    'A review is visible again.',
  ),

  [NotificationType.PROMOTION_APPROVED]: sys(
    'promo',
    'promotions',
    [OWNER],
    'Promotion approved',
    'Your promotion was approved.',
  ),
  [NotificationType.PROMOTION_REJECTED]: sys(
    'promo',
    'promotions',
    [OWNER],
    'Promotion rejected',
    'Your promotion was rejected.',
  ),

  [NotificationType.WALLET_PIN_UPDATED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Wallet PIN updated',
    'Your wallet PIN was updated.',
  ),
  [NotificationType.WALLET_TRANSFER_SENT]: sys(
    'wallet',
    'wallet',
    [USER],
    'Points sent',
    'You sent points.',
  ),
  [NotificationType.WALLET_TRANSFER_RECEIVED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Points received',
    'You received points.',
  ),
  [NotificationType.WALLET_ADJUSTED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Wallet adjusted',
    'Your wallet points were adjusted.',
  ),
  [NotificationType.WALLET_WITHDRAW_REQUESTED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Withdrawal requested',
    'Your withdrawal request was submitted.',
  ),
  [NotificationType.WALLET_WITHDRAW_NEW]: sys(
    'wallet',
    'wallet',
    [PAYOUT_OPS],
    'New withdrawal request',
    'A wallet withdrawal needs review.',
    { excludeActor: true },
  ),
  [NotificationType.WALLET_WITHDRAW_APPROVED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Withdrawal approved',
    'Your withdrawal was approved.',
  ),
  [NotificationType.WALLET_WITHDRAW_REJECTED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Withdrawal rejected',
    'Your withdrawal was rejected.',
  ),
  [NotificationType.WALLET_WITHDRAW_COMPLETED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Withdrawal completed',
    'Your withdrawal was processed.',
  ),
  [NotificationType.WALLET_WITHDRAW_PAY_FAILED]: sys(
    'wallet',
    'wallet',
    [USER],
    'Withdrawal pay failed',
    'Your withdrawal payout failed.',
  ),
  [NotificationType.WALLET_WITHDRAW_STAFF_APPROVED]: sys(
    'wallet',
    'wallet',
    [PAYOUT_OPS],
    'Withdrawal approved (staff)',
    'A withdrawal was approved.',
    { excludeActor: true },
  ),
  [NotificationType.WALLET_WITHDRAW_STAFF_REJECTED]: sys(
    'wallet',
    'wallet',
    [PAYOUT_OPS],
    'Withdrawal rejected (staff)',
    'A withdrawal was rejected.',
    { excludeActor: true },
  ),
  [NotificationType.WALLET_WITHDRAW_STAFF_PROCESSED]: sys(
    'wallet',
    'wallet',
    [PAYOUT_OPS],
    'Withdrawal processed (staff)',
    'A withdrawal was processed.',
    { excludeActor: true },
  ),
  [NotificationType.WALLET_WITHDRAW_STAFF_PAY_FAILED]: sys(
    'wallet',
    'wallet',
    [PAYOUT_OPS],
    'Withdrawal pay failed (staff)',
    'A withdrawal payout failed.',
    { excludeActor: true },
  ),

  [NotificationType.INVENTORY_SLIP_PENDING]: sys(
    'inventory',
    'inventory',
    [OWNER, SHOP_INVENTORY],
    'Inventory slip pending',
    'An inventory slip is waiting for approval.',
    { excludeActor: true },
  ),
  [NotificationType.INVENTORY_SLIP_APPROVED]: sys(
    'inventory',
    'inventory',
    [CREATED],
    'Inventory slip approved',
    'Your inventory slip was approved.',
  ),
  [NotificationType.INVENTORY_SLIP_REJECTED]: sys(
    'inventory',
    'inventory',
    [CREATED],
    'Inventory slip rejected',
    'Your inventory slip was rejected.',
  ),
  [NotificationType.INVENTORY_TRANSFER_PENDING]: sys(
    'inventory',
    'inventory',
    [OWNER, SHOP_INVENTORY],
    'Transfer pending',
    'An inventory transfer is waiting for approval.',
    { excludeActor: true },
  ),
  [NotificationType.INVENTORY_TRANSFER_APPROVED]: sys(
    'inventory',
    'inventory',
    [CREATED, SHOP_WAREHOUSE],
    'Transfer approved',
    'An inventory transfer was approved.',
  ),
  [NotificationType.INVENTORY_TRANSFER_RECEIVED]: sys(
    'inventory',
    'inventory',
    [CREATED, APPROVED],
    'Transfer received',
    'An inventory transfer was received.',
  ),

  [NotificationType.COMMISSION_REFERRAL_CREDITED]: sys(
    'commission',
    'commission',
    [USER],
    'Referral commission credited',
    'Referral commission was credited to your wallet.',
  ),
  [NotificationType.COMMISSION_TEAM_CREDITED]: sys(
    'commission',
    'commission',
    [USER],
    'Team commission credited',
    'Team commission was credited to your wallet.',
  ),
  [NotificationType.COMMISSION_GLOBAL_CREDITED]: sys(
    'commission',
    'commission',
    [USER],
    'Global fund credited',
    'Global fund commission was credited to your wallet.',
  ),
  [NotificationType.COMMISSION_LOYALTY_CREDITED]: sys(
    'commission',
    'commission',
    [USER],
    'Loyalty commission credited',
    'Loyalty commission was credited to your wallet.',
  ),
  [NotificationType.COMMISSION_REFERRAL_TRIGGERED]: sys(
    'commission',
    'commission',
    [USER],
    'Referral commission triggered',
    'A referral commission was triggered.',
  ),
  [NotificationType.COMMISSION_REFERRAL_SKIPPED_NOT_SELLER]: sys(
    'commission',
    'commission',
    [USER],
    'Referral commission skipped',
    'Referral commission was skipped.',
  ),
  [NotificationType.COMMISSION_JOB_FAILED]: sys(
    'commission',
    'commission',
    [PLATFORM_OPS],
    'Commission job failed',
    'A commission job failed.',
  ),
  [NotificationType.DIVIDEND_CREDITED]: sys(
    'commission',
    'commission',
    [USER],
    'Dividend credited',
    'Your quarterly dividend was credited to your wallet.',
  ),
  [NotificationType.DIVIDEND_SETTLEMENT_FAILED]: sys(
    'commission',
    'commission',
    [PAYOUT_OPS],
    'Dividend settlement failed',
    'A quarterly dividend settlement failed its reconciliation check and needs a manual review.',
  ),
  [NotificationType.DIVIDEND_SETTLEMENT_BLOCKED]: sys(
    'commission',
    'commission',
    [PAYOUT_OPS],
    'Dividend settlement blocked',
    'A quarterly dividend settlement cannot proceed (an account keeps failing, or the fx rate is unusable) and needs a review.',
  ),
  [NotificationType.MLM_RANK_UPDATED]: sys(
    'mlm',
    'mlm',
    [USER],
    'MLM rank updated',
    'Your MLM rank was updated.',
  ),
  [NotificationType.MLM_RANK_UPGRADED]: sys(
    'mlm',
    'mlm',
    [USER],
    'MLM rank upgraded',
    'Your MLM rank was upgraded.',
  ),
  [NotificationType.MLM_REFERRER_UPDATED]: sys(
    'mlm',
    'mlm',
    [USER],
    'Referrer updated',
    'Your referrer was updated.',
  ),
  [NotificationType.MLM_DOWNLINE_ASSIGNED]: sys(
    'mlm',
    'mlm',
    [USER],
    'Downline assigned',
    'A downline member was assigned to you.',
  ),
  [NotificationType.MLM_REFERRAL_RATE_UPDATED]: sys(
    'mlm',
    'mlm',
    [PLATFORM_OPS, USER],
    'Referral rate updated',
    'An MLM referral rate was updated.',
  ),
};

export function getCatalogEntry(
  type: NotificationType,
): NotificationCatalogEntry {
  return NOTIFICATION_CATALOG[type];
}

export function interpolateCatalogText(
  template: string,
  vars: Record<string, string>,
): string {
  let text = template;
  for (const [key, value] of Object.entries(vars)) {
    text = text.replaceAll(`{${key}}`, value);
  }
  return text.replace(/\s{2,}/g, ' ').trim();
}

export function catalogRolesForEntry(
  entry: NotificationCatalogEntry,
): UserRole[] {
  const roles = new Set<UserRole>();
  for (const rule of entry.audience) {
    // Shop-scoped CS/warehouse stay in `shopRoles` — do not tick platform CS.
    if (rule.kind === 'roles') {
      for (const r of rule.roles) roles.add(r);
    }
  }
  return [...roles];
}

export function catalogActorsForEntry(
  entry: NotificationCatalogEntry,
): CatalogActor[] {
  return entry.audience
    .filter((r): r is { kind: 'actor'; actor: CatalogActor } => r.kind === 'actor')
    .map((r) => r.actor);
}
