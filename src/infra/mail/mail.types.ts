export type MailTemplate =
  | 'OTP_REGISTER'
  | 'OTP_EMAIL_CHANGE'
  | 'OTP_PASSWORD_RESET'
  | 'OTP_WALLET_PIN'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_UNLOCKED'
  | 'ACCOUNT_DELETED'
  | 'SHOP_APPROVED'
  | 'SHOP_REJECTED'
  | 'SHOP_SUSPENDED'
  | 'PRODUCT_APPROVED'
  | 'PRODUCT_REJECTED'
  | 'PRODUCT_HIDDEN'
  | 'STAFF_ROLE_ASSIGNED'
  | 'ORDER_CANCELLED'
  | 'ORDER_PLACED_BY_ADMIN'
  | 'SELLER_PAYOUT_COMPLETED'
  | 'SELLER_PAYOUT_REJECTED'
  | 'ORDER_STALE_BILL_REMINDER';

export interface SendMailInput {
  template: MailTemplate;
  to: string;
  variables: Record<string, string>;
}
