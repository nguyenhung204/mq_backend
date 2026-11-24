/**
 * Dividend demo quarter (2026 Q3: slots + eligible orders) for the customer test. CREATE-ONLY and idempotent, safe on a
 * database in use; needs the test accounts (seed-test-accounts). See seeding/dividend-q3-demo.ts for what it creates.
 *
 *   node /app/seed-run.js seed-dividend-demo.js
 */
import 'dotenv/config';
import { DataSource } from 'typeorm';
import { DIVIDEND_Q3_DEMO_ENTITIES, seedDividendQ3Demo } from './seeding/dividend-q3-demo';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const ds = new DataSource({ type: 'postgres', url: databaseUrl, entities: DIVIDEND_Q3_DEMO_ENTITIES, synchronize: false });
  await ds.initialize();
  try {
    await seedDividendQ3Demo(ds, (m) => console.log(m));
  } finally {
    await ds.destroy();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exitCode = 1;
});
