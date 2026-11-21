import { DataSource } from 'typeorm';
import { DividendSettlements1724830000000 } from './migrations/1724830000000-DividendSettlements';

/**
 * C5 dev-sync guard (TYPEORM_SYNC=true runs `synchronize()` BEFORE the migrations, see app.module).
 *
 * The entity sync builds the two settlement tables from the entities, then drops what it does not know (the CHECKs, the
 * partial unique index on the wallet transaction, the foreign key, the guard triggers). The migration is idempotent, so it
 * is applied again after the sync and puts everything back. Not used when TYPEORM_SYNC is off (production).
 */
export async function dividendSettlementsAfterSync(ds: DataSource): Promise<void> {
  const qr = ds.createQueryRunner();
  try {
    await new DividendSettlements1724830000000().up(qr);
  } finally {
    await qr.release();
  }
}
