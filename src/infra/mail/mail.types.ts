export type MailTemplate =
  | 'OTP_REGISTER'
  | 'OTP_EMAIL_CHANGE'
  | 'OTP_PASSWORD_RESET'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_UNLOCKED'
  | 'ACCOUNT_DELETED'
  | 'SHOP_APPROVED'
  | 'SHOP_REJECTED'
  | 'SHOP_SUSPENDED';

export interface SendMailInput {
  template: MailTemplate;
  to: string;
  variables: Record<string, string>;
}
