import { DataSource } from 'typeorm';
import { Logger } from '@nestjs/common';

const logger = new Logger('AutoMigrate');

/**
 * Run pending migrations on app startup.
 * Only executes migrations that haven't been applied yet (tracked in `typeorm_migrations` table).
 * Safe to run multiple times — idempotent.
 */
export async function runMigrations(dataSource: DataSource): Promise<void> {
  const pending = await dataSource.showMigrations();
  if (!pending) {
    logger.log('No pending migrations');
    return;
  }
  logger.log('Running pending migrations...');
  const applied = await dataSource.runMigrations({ transaction: 'each' });
  for (const m of applied) {
    logger.log(`Applied migration: ${m.name}`);
  }
  logger.log(`${applied.length} migration(s) applied`);
}
