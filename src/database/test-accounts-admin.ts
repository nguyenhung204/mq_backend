/**
 * Operator tool for the test accounts of a server in use (see seeding/test-accounts-admin.ts). Run it in the backend container:
 *   docker compose exec mq-backend node dist/database/test-accounts-admin.js check
 *   docker compose exec -e NEW_TEST_PASSWORD='...' mq-backend node dist/database/test-accounts-admin.js set-password
 *   docker compose exec mq-backend node dist/database/test-accounts-admin.js fix-data
 *   docker compose exec mq-backend node dist/database/test-accounts-admin.js lock
 * `check` only reads. Passwords are never printed.
 */
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { RedisKeys } from '../common/constants/redis-keys';
import { checkTestAccounts, fixTestData, lockTestAccounts, setTestPassword } from './seeding/test-accounts-admin';

async function endSessions(userIds: string[]): Promise<void> {
  if (!process.env.REDIS_URL) throw new Error('REDIS_URL is required');
  const redis = new Redis(process.env.REDIS_URL);
  try {
    for (const id of userIds) {
      const jtis = await redis.smembers(RedisKeys.userRefreshSet(id));
      await redis.del(...jtis.map((j) => RedisKeys.refreshToken(j)), RedisKeys.userRefreshSet(id));
    }
  } finally {
    await redis.quit();
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (!['check', 'set-password', 'fix-data', 'lock'].includes(command)) {
    throw new Error('usage: node dist/database/test-accounts-admin.js check | set-password | fix-data | lock');
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const ds = await new DataSource({ type: 'postgres', url: process.env.DATABASE_URL }).initialize();
  try {
    if (command === 'check') console.log(JSON.stringify(await checkTestAccounts(ds), null, 2));
    if (command === 'fix-data') console.log(JSON.stringify(await fixTestData(ds), null, 2));
    if (command === 'set-password') {
      const ids = await setTestPassword(ds, process.env.NEW_TEST_PASSWORD ?? '');
      await endSessions(ids);
      console.log(`New password set for ${ids.length} test accounts; they must sign in again.`);
    }
    if (command === 'lock') {
      const ids = await lockTestAccounts(ds);
      await endSessions(ids);
      console.log(`${ids.length} test accounts locked.`);
    }
  } finally {
    await ds.destroy();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
