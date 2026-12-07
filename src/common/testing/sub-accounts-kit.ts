import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import { SubAccounts1724820000000 } from '../../database/migrations/1724820000000-SubAccounts';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../infra/logging/audit-log.repository';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmClosure } from '../../modules/mlm/entities/mlm-closure.entity';
import { MlmClosureService } from '../../modules/mlm/mlm-closure.service';
import { Region } from '../../modules/regions/entities/region.entity';
import { RegionsService } from '../../modules/regions/regions.service';
import { SettingsService } from '../../modules/settings/settings.service';
import { SystemSettingHistory } from '../../modules/settings/entities/system-setting-history.entity';
import { SystemSetting } from '../../modules/settings/entities/system-setting.entity';
import { SubAccountInvite } from '../../modules/sub-accounts/entities/sub-account-invite.entity';
import { SubAccountsCoreService } from '../../modules/sub-accounts/sub-accounts-core.service';
import { User } from '../../modules/users/entities/user.entity';
import { UsersRepository } from '../../modules/users/users.repository';
import { UsersService } from '../../modules/users/users.service';
import { PayoutRequest } from '../../modules/wallet/entities/payout-request.entity';
import { Wallet } from '../../modules/wallet/entities/wallet.entity';
import { WalletTransaction } from '../../modules/wallet/entities/wallet-transaction.entity';
import { WalletLedgerService } from '../../modules/wallet/wallet-ledger.service';
import { fakeRedis } from './fake-redis';
import { dropScratchDb, openScratchDb } from './scratch-db';

export const SUB_ACCOUNT_ENTITIES = [
  User,
  MlmClosure,
  Wallet,
  WalletTransaction,
  PayoutRequest,
  SystemSetting,
  SystemSettingHistory,
  Region,
  SubAccountInvite,
  AuditLog,
];

/**
 * C4 test kit (real Postgres): the entity sync builds the schema (as the other DB specs do), then the C4 migration is applied
 * on top (FKs + triggers). Real services: core, settings, closure, wallet ledger, regions, audit, users repository.
 */
export async function openSubAccountsDb(base: string) {
  const ds = await openScratchDb(base, { entities: SUB_ACCOUNT_ENTITIES, synchronize: true });
  const qr = ds.createQueryRunner();
  await new SubAccounts1724820000000().up(qr);
  await qr.release();
  await ds.query(
    `INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei'),('VN','Vietnam','Asia/Ho_Chi_Minh') ON CONFLICT DO NOTHING`,
  );
  const audit = new AuditLogger(
    { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
    new AuditLogRepository(ds.getRepository(AuditLog)),
    ds,
  );
  const settings = new SettingsService(ds, audit);
  const closure = new MlmClosureService(ds.getRepository(MlmClosure));
  const wallet = new WalletLedgerService(
    ds.getRepository(Wallet),
    ds.getRepository(WalletTransaction),
  );
  const regions = new RegionsService(ds.getRepository(Region));
  const events = new EventEmitter2();
  const redis = fakeRedis();
  const core = new SubAccountsCoreService(ds, settings, closure, wallet, regions, audit, events, redis as never);
  const usersRepo = new UsersRepository(ds.getRepository(User));
  const users = new UsersService(usersRepo);

  /** A normal (root) account with its closure self row, inserted the way the older specs do (raw SQL). */
  const mkUser = async (
    opts: { roles?: string; status?: string; email?: string; referrerId?: string | null } = {},
  ): Promise<string> => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles, status, referrer_id) VALUES ($1, $2, 'x', $3, $4, $5)`,
      [
        id,
        opts.email ?? `u${id.slice(0, 8)}@example.com`,
        opts.roles ?? 'BUYER',
        opts.status ?? 'ACTIVE',
        opts.referrerId ?? null,
      ],
    );
    await closure.syncOnRegister(id, opts.referrerId ?? null);
    return id;
  };

  return {
    ds,
    audit,
    events,
    redis,
    settings,
    closure,
    wallet,
    regions,
    core,
    usersRepo,
    users,
    mkUser,
    close: () => dropScratchDb(ds, base),
  };
}

export type SubAccountsKit = Awaited<ReturnType<typeof openSubAccountsDb>>;
