/**
 * Short-email test accounts (sa@mq.com, ad@, ke@, cs@, kho@, ban@, mua@, a@ ... d@ ...), one test shop with stocked products.
 * CREATE-ONLY: what already exists is never touched (see seeding/test-accounts.ts), so it is safe on a database in use.
 * SEED_UPDATE_EXISTING=1 overwrites existing rows (throw-away databases only).
 *
 * Run inside the backend image through deploy/scripts/seed-run.js (it configures the bank-info cipher):
 *   node /app/seed-run.js seed-test-accounts.js
 */
import 'dotenv/config';
import { DataSource } from 'typeorm';
import { TEST_ACCOUNTS_ENTITIES, seedTestAccounts } from './seeding/test-accounts';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  // SEC-01: one of these accounts is a SUPER_ADMIN, so there is no default password
  const password = (process.env.TEST_ACCOUNTS_PASSWORD ?? '').replace(/^"|"$/g, '');
  if (!password) throw new Error('TEST_ACCOUNTS_PASSWORD is required (no default): set it in .env, or SEED_TEST_ACCOUNTS=0 to skip these accounts');
  const ds = new DataSource({ type: 'postgres', url: databaseUrl, entities: TEST_ACCOUNTS_ENTITIES, synchronize: false });
  await ds.initialize();
  try {
    await seedTestAccounts(ds, { password, resetExisting: process.env.SEED_UPDATE_EXISTING === '1' });
  } finally {
    await ds.destroy();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exitCode = 1;
});
