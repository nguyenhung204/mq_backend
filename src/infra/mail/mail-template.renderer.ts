import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { MailTemplate } from './mail.types';

interface TemplateDefinition {
  file: string;
  title: string;
  subject: string;
}

const TEMPLATE_MAP: Record<MailTemplate, TemplateDefinition> = {
  OTP_REGISTER: {
    file: 'otp-register.html',
    title: 'Verify your registration',
    subject: 'MQ Shopping registration OTP',
  },
  OTP_EMAIL_CHANGE: {
    file: 'otp-email-change.html',
    title: 'Verify your new email',
    subject: 'MQ Shopping email change OTP',
  },
  OTP_PASSWORD_RESET: {
    file: 'otp-password-reset.html',
    title: 'Reset your password',
    subject: 'MQ Shopping password reset OTP',
  },
  SUB_ACCOUNT_CLAIM: {
    file: 'sub-account-claim.html',
    title: 'An account was set up for you',
    subject: 'MQ Shopping: confirm the account set up for you',
  },
  OTP_WALLET_PIN: {
    file: 'otp-wallet-pin.html',
    title: 'Verify wallet PIN change',
    subject: 'MQ Shopping wallet PIN OTP',
  },
  ACCOUNT_LOCKED: {
    file: 'account-locked.html',
    title: 'Your account has been locked',
    subject: 'Your MQ Shopping account has been locked',
  },
  ACCOUNT_UNLOCKED: {
    file: 'account-unlocked.html',
    title: 'Your account has been unlocked',
    subject: 'Your MQ Shopping account has been unlocked',
  },
  ACCOUNT_DELETED: {
    file: 'account-deleted.html',
    title: 'Your account has been deleted',
    subject: 'Your MQ Shopping account has been deleted',
  },
  SHOP_APPROVED: {
    file: 'shop-approved.html',
    title: 'Your shop has been approved',
    subject: 'Your MQ Shopping shop has been approved',
  },
  SHOP_REJECTED: {
    file: 'shop-rejected.html',
    title: 'Your shop application was rejected',
    subject: 'Your MQ Shopping shop application was rejected',
  },
  SHOP_SUSPENDED: {
    file: 'shop-suspended.html',
    title: 'Your shop has been suspended',
    subject: 'Your MQ Shopping shop has been suspended',
  },
  PRODUCT_APPROVED: {
    file: 'product-approved.html',
    title: 'Your product has been approved',
    subject: 'Your MQ Shopping product has been approved',
  },
  PRODUCT_REJECTED: {
    file: 'product-rejected.html',
    title: 'Your product was rejected',
    subject: 'Your MQ Shopping product was rejected',
  },
  PRODUCT_HIDDEN: {
    file: 'product-hidden.html',
    title: 'Your product has been hidden',
    subject: 'Your MQ Shopping product has been hidden',
  },
  STAFF_ROLE_ASSIGNED: {
    file: 'staff-role-assigned.html',
    title: 'You have been assigned a shop role',
    subject: 'MQ Shopping — staff role assignment',
  },
  ORDER_CANCELLED: {
    file: 'order-cancelled.html',
    title: 'Your order has been cancelled',
    subject: 'Your MQ Shopping order was cancelled',
  },
  ORDER_PLACED_BY_ADMIN: {
    file: 'order-placed-by-admin.html',
    title: 'An order was created for you',
    subject: 'MQ Shopping — order created by support',
  },
  SELLER_PAYOUT_COMPLETED: {
    file: 'seller-payout-completed.html',
    title: 'Shop reconciliation recorded',
    subject: 'MQ Shopping — shop reconciliation recorded',
  },
  SELLER_PAYOUT_REJECTED: {
    file: 'seller-payout-rejected.html',
    title: 'Shop reconciliation rejected',
    subject: 'MQ Shopping — shop reconciliation rejected',
  },
  ORDER_STALE_BILL_REMINDER: {
    file: 'order-stale-bill-reminder.html',
    title: 'A payment proof is waiting for you',
    subject: 'MQ Shopping — a payment proof is waiting for your review',
  },
};

export class MailTemplateRenderer {
  private templatesDir: string | null = null;

  getSubject(template: MailTemplate): string {
    return TEMPLATE_MAP[template].subject;
  }

  render(template: MailTemplate, variables: Record<string, string>): string {
    const definition = TEMPLATE_MAP[template];
    const body = this.readFile(definition.file);
    const safeVars = this.escapeVariables({
      ...variables,
      title: definition.title,
      message: variables.message ?? 'Notification from MQ Shopping.',
      ttlMinutes: variables.ttlMinutes ?? '10',
      code: variables.code ?? '',
      shopName: variables.shopName ?? 'your shop',
      productTitle: variables.productTitle ?? 'your product',
      roleLabel: variables.roleLabel ?? 'staff',
      role: variables.role ?? '',
      temporaryPassword: variables.temporaryPassword ?? '',
      fullName: variables.fullName ?? 'there',
      orderCode: variables.orderCode ?? '',
      link: variables.link ?? '',
      total: variables.total ?? '',
      currency: variables.currency ?? 'TWD',
      status: variables.status ?? '',
    });

    const filledBody = this.interpolate(body, safeVars);
    return this.interpolate(this.readFile('_layout.html'), {
      ...safeVars,
      body: filledBody,
    });
  }

  private getTemplatesDir(): string {
    if (this.templatesDir) {
      return this.templatesDir;
    }

    const candidates = [
      join(process.cwd(), 'src/infra/mail/templates'),
      join(__dirname, 'templates'),
      join(process.cwd(), 'dist/infra/mail/templates'),
    ];

    for (const dir of candidates) {
      if (existsSync(join(dir, '_layout.html'))) {
        this.templatesDir = dir;
        return dir;
      }
    }

    throw new Error(
      `Mail templates not found. Checked: ${candidates.join(', ')}`,
    );
  }

  private readFile(fileName: string): string {
    return readFileSync(join(this.getTemplatesDir(), fileName), 'utf8');
  }

  private interpolate(
    source: string,
    variables: Record<string, string>,
  ): string {
    return source.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
      return variables[key] ?? '';
    });
  }

  private escapeVariables(
    variables: Record<string, string>,
  ): Record<string, string> {
    const escaped: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables)) {
      escaped[key] = this.escapeHtml(value);
    }
    return escaped;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
