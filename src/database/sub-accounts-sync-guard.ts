import { DataSource } from 'typeorm';
import { SubAccounts1724820000000 } from './migrations/1724820000000-SubAccounts';

/**
 * C4 dev-sync guard (TYPEORM_SYNC=true runs `synchronize()` BEFORE the migrations, see app.module).
 *
 * The new `users` / `sub_account_invites` columns are additive with defaults, so no before-sync step is needed. The
 * entities carry no relation for the self-referencing FKs and the sync drops what it does not know (the two FKs, the
 * trigger-backed behaviour stays), so the idempotent migration is applied again after the sync.
 * Not used when TYPEORM_SYNC is off (production): the migration runs once, normally.
 */
export async function subAccountsAfterSync(ds: DataSource): Promise<void> {
  const qr = ds.createQueryRunner();
  try {
    await new SubAccounts1724820000000().up(qr);
  } finally {
    await qr.release();
  }
}
