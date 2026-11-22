import { DataSource } from 'typeorm';
import { CountryRegions1724810000000 } from './migrations/1724810000000-CountryRegions';

/**
 * C3a dev-sync guards (TYPEORM_SYNC=true runs `synchronize()` BEFORE the migrations, see app.module).
 *
 *  - BEFORE the sync: on a database that already holds an `orders` table without `region_code`, the sync's own
 *    `ADD COLUMN ... NOT NULL` (no default on purpose: INV-G8) fails on existing rows and the backfilling migration would
 *    never run. So the migration (idempotent) is applied first.
 *  - AFTER the sync: the entities carry no foreign-key relation to `regions`, so the sync drops the three FKs. The migration
 *    is idempotent and recreates what is missing.
 * Not used when TYPEORM_SYNC is off (production): the migration runs once, normally.
 */
export async function regionsBeforeSync(ds: DataSource): Promise<void> {
  const qr = ds.createQueryRunner();
  try {
    const hasOrders = await qr.hasTable('orders');
    if (!hasOrders) return;
    if (await qr.hasColumn('orders', 'region_code')) return;
    await new CountryRegions1724810000000().up(qr);
  } finally {
    await qr.release();
  }
}

export async function regionsAfterSync(ds: DataSource): Promise<void> {
  const qr = ds.createQueryRunner();
  try {
    await new CountryRegions1724810000000().up(qr);
  } finally {
    await qr.release();
  }
}
