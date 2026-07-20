import { MailJob, MailJobType } from '../../infra/memory/memory.store';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const BRAND = 'MQ Shopping';

export function renderMailJob(job: MailJob): RenderedEmail {
  switch (job.type as MailJobType) {
    case 'OTP_REGISTER':
      return otpEmail({
        subject: `Your ${BRAND} verification code`,
        eyebrow: 'Welcome',
        headline: 'Confirm your email',
        body: 'Enter this code to finish creating your account. It expires in 10 minutes.',
        code: String(job.payload.code ?? ''),
      });
    case 'OTP_EMAIL_CHANGE':
      return otpEmail({
        subject: `Confirm your new email — ${BRAND}`,
        eyebrow: 'Email update',
        headline: 'Verify your new address',
        body: 'Use this code to confirm the email change on your account. It expires in 10 minutes.',
        code: String(job.payload.code ?? ''),
      });
    case 'OTP_PASSWORD_RESET':
      return otpEmail({
        subject: `Reset your ${BRAND} password`,
        eyebrow: 'Security',
        headline: 'Password reset code',
        body: 'Enter this code to set a new password. It expires in 10 minutes. If you did not request a reset, you can ignore this email.',
        code: String(job.payload.code ?? ''),
      });
    case 'OTP_WALLET_PIN':
      return otpEmail({
        subject: `Your ${BRAND} wallet PIN code`,
        eyebrow: 'Wallet security',
        headline: 'Confirm Level-2 PIN change',
        body: 'Enter this code to set or change your wallet PIN. It expires in 5 minutes.',
        code: String(job.payload.code ?? ''),
      });
    case 'ACCOUNT_LOCKED':
      return noticeEmail({
        subject: `Your ${BRAND} account was locked`,
        eyebrow: 'Security',
        headline: 'Account locked',
        body: 'An administrator locked your account. You will not be able to sign in until it is unlocked. If this looks unexpected, contact support.',
        tone: 'warm',
      });
    case 'ACCOUNT_UNLOCKED':
      return noticeEmail({
        subject: `Your ${BRAND} account is active again`,
        eyebrow: 'Good news',
        headline: 'Account unlocked',
        body: 'Your account is active again. You can sign in and continue shopping as usual.',
        tone: 'calm',
      });
    case 'ACCOUNT_DELETED':
      return noticeEmail({
        subject: `Your ${BRAND} account was removed`,
        eyebrow: 'Account update',
        headline: 'Account deleted',
        body: 'Your account was permanently removed. This email address can be used to register again anytime.',
        tone: 'neutral',
      });
    case 'INVENTORY_SLIP_APPROVED': {
      const summary = String(job.payload.summary ?? '');
      const slipId = String(job.payload.slipId ?? '');
      return noticeEmail({
        subject: `Inventory slip approved — ${BRAND}`,
        eyebrow: 'Warehouse',
        headline: 'Stock slip approved',
        body: `Your inventory slip${slipId ? ` (${slipId.slice(0, 8)}…)` : ''} was approved. Stock updated for: ${summary || 'your SKUs'}.`,
        tone: 'calm',
      });
    }
    case 'INVENTORY_SLIP_REJECTED': {
      const summary = String(job.payload.summary ?? '');
      const slipId = String(job.payload.slipId ?? '');
      return noticeEmail({
        subject: `Inventory slip rejected — ${BRAND}`,
        eyebrow: 'Warehouse',
        headline: 'Stock slip rejected',
        body: `Your inventory slip${slipId ? ` (${slipId.slice(0, 8)}…)` : ''} was rejected. No stock change. Lines: ${summary || 'your SKUs'}.`,
        tone: 'warm',
      });
    }
    case 'SHOP_APPLICATION_NEW': {
      const shopName = String(job.payload.shopName ?? 'a shop');
      const shopId = String(job.payload.shopId ?? '');
      return noticeEmail({
        subject: `New shop application — ${BRAND}`,
        eyebrow: 'Admin review',
        headline: 'Shop application pending',
        body: `A new shop application for “${shopName}”${shopId ? ` (${shopId.slice(0, 8)}…)` : ''} is waiting for review.`,
        tone: 'neutral',
      });
    }
    case 'SHOP_APPROVED': {
      const shopId = String(job.payload.shopId ?? '');
      return noticeEmail({
        subject: `Your shop was approved — ${BRAND}`,
        eyebrow: 'Shop onboarding',
        headline: 'Shop approved',
        body: `Congratulations — your shop application${shopId ? ` (${shopId.slice(0, 8)}…)` : ''} was approved. You can start listing products as a seller.`,
        tone: 'calm',
      });
    }
    case 'SHOP_REJECTED': {
      const reason = String(job.payload.reason ?? 'Please review and resubmit.');
      return noticeEmail({
        subject: `Your shop application was rejected — ${BRAND}`,
        eyebrow: 'Shop onboarding',
        headline: 'Shop rejected',
        body: `Your shop application was rejected. Reason: ${reason}. You may update documents and resubmit.`,
        tone: 'warm',
      });
    }
    case 'SHOP_VIOLATION': {
      const reason = String(job.payload.reason ?? 'Policy violation');
      return noticeEmail({
        subject: `Your shop was locked for violation — ${BRAND}`,
        eyebrow: 'Policy',
        headline: 'Shop locked',
        body: `Your shop was locked due to a policy violation. Reason: ${reason}. Please contact an administrator.`,
        tone: 'warm',
      });
    }
    default:
      return noticeEmail({
        subject: `${BRAND} notification`,
        eyebrow: 'Update',
        headline: 'You have a new notice',
        body: 'There is a new update related to your MQ Shopping account.',
        tone: 'neutral',
      });
  }
}

function otpEmail(input: {
  subject: string;
  eyebrow: string;
  headline: string;
  body: string;
  code: string;
}): RenderedEmail {
  const text = `${input.headline}\n\n${input.body}\n\nCode: ${input.code}\n\n— ${BRAND}`;
  const html = layout({
    subject: input.subject,
    eyebrow: input.eyebrow,
    headline: input.headline,
    bodyHtml: `<p style="margin:0 0 28px;font-size:16px;line-height:1.65;color:#5b6472;">${escapeHtml(input.body)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto 8px;">
        <tr>
          <td style="background:linear-gradient(180deg,#f7fafc 0%,#eef4f8 100%);border:1px solid #d9e4ec;border-radius:16px;padding:22px 36px;text-align:center;">
            <div style="font-family:'SF Mono',ui-monospace,Menlo,Consolas,monospace;font-size:34px;letter-spacing:10px;font-weight:600;color:#1a2b3c;line-height:1;">${escapeHtml(input.code)}</div>
          </td>
        </tr>
      </table>
      <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#8a94a3;text-align:center;">Don’t share this code with anyone.</p>`,
  });
  return { subject: input.subject, html, text };
}

function noticeEmail(input: {
  subject: string;
  eyebrow: string;
  headline: string;
  body: string;
  tone: 'calm' | 'warm' | 'neutral';
}): RenderedEmail {
  const accent =
    input.tone === 'warm' ? '#c4785a' : input.tone === 'calm' ? '#3d8f7a' : '#5b7c99';
  const text = `${input.headline}\n\n${input.body}\n\n— ${BRAND}`;
  const html = layout({
    subject: input.subject,
    eyebrow: input.eyebrow,
    headline: input.headline,
    accent,
    bodyHtml: `<p style="margin:0;font-size:16px;line-height:1.65;color:#5b6472;">${escapeHtml(input.body)}</p>`,
  });
  return { subject: input.subject, html, text };
}

function layout(input: {
  subject: string;
  eyebrow: string;
  headline: string;
  bodyHtml: string;
  accent?: string;
}): string {
  const accent = input.accent ?? '#4a7c8c';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light" />
  <title>${escapeHtml(input.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#e8eef2;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">
    ${escapeHtml(input.headline)} — ${BRAND}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e8eef2;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
          <tr>
            <td style="padding:0 8px 28px;text-align:center;">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:22px;letter-spacing:0.02em;color:#1a2b3c;font-weight:400;">
                ${BRAND}
              </div>
            </td>
          </tr>
          <tr>
            <td style="background:#ffffff;border-radius:24px;overflow:hidden;box-shadow:0 18px 50px rgba(26,43,60,0.08);">
              <div style="height:4px;background:linear-gradient(90deg,${accent} 0%,#9eb8c4 100%);"></div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:36px 36px 40px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                    <p style="margin:0 0 10px;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:${accent};font-weight:600;">
                      ${escapeHtml(input.eyebrow)}
                    </p>
                    <h1 style="margin:0 0 18px;font-family:Georgia,'Times New Roman',serif;font-size:28px;line-height:1.25;font-weight:400;color:#1a2b3c;">
                      ${escapeHtml(input.headline)}
                    </h1>
                    ${input.bodyHtml}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 16px 0;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:0;font-size:12px;line-height:1.6;color:#8a94a3;">
                You’re receiving this because of activity on your ${BRAND} account.<br />
                Soft commerce, thoughtfully delivered.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
