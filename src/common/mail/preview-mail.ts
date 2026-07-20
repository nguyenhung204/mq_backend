/**
 * Open in a browser to preview soft modern mail templates:
 *   npx ts-node src/common/mail/preview-mail.ts
 * Writes previews/mail/*.html
 */
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { renderMailJob } from './mail.templates';
import type { MailJob } from '../../infra/memory/memory.store';

const samples: MailJob[] = [
  { type: 'OTP_REGISTER', to: 'you@example.com', payload: { code: '482913' } },
  { type: 'OTP_EMAIL_CHANGE', to: 'you@example.com', payload: { code: '719204' } },
  { type: 'OTP_PASSWORD_RESET', to: 'you@example.com', payload: { code: '301582' } },
  { type: 'ACCOUNT_LOCKED', to: 'you@example.com', payload: {} },
  { type: 'ACCOUNT_UNLOCKED', to: 'you@example.com', payload: {} },
  { type: 'ACCOUNT_DELETED', to: 'you@example.com', payload: {} },
  {
    type: 'INVENTORY_SLIP_APPROVED',
    to: 'you@example.com',
    payload: { slipId: 'slip-demo', summary: 'SKU-001×10, SKU-002×5' },
  },
  {
    type: 'INVENTORY_SLIP_REJECTED',
    to: 'you@example.com',
    payload: { slipId: 'slip-demo', summary: 'SKU-001×10' },
  },
  {
    type: 'SHOP_APPLICATION_NEW',
    to: 'admin@example.com',
    payload: { shopId: 'shop-demo', shopName: 'Sunrise Mart' },
  },
  {
    type: 'SHOP_APPROVED',
    to: 'you@example.com',
    payload: { shopId: 'shop-demo' },
  },
  {
    type: 'SHOP_REJECTED',
    to: 'you@example.com',
    payload: { shopId: 'shop-demo', reason: 'Incomplete documents' },
  },
  {
    type: 'SHOP_VIOLATION',
    to: 'you@example.com',
    payload: { shopId: 'shop-demo', reason: 'Policy violation' },
  },
];

const outDir = join(process.cwd(), 'previews', 'mail');
mkdirSync(outDir, { recursive: true });

for (const job of samples) {
  const rendered = renderMailJob(job);
  const file = join(outDir, `${job.type.toLowerCase()}.html`);
  writeFileSync(file, rendered.html, 'utf8');
  console.log(`wrote ${file} — ${rendered.subject}`);
}
