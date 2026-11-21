import 'reflect-metadata';
import { fakeRedis } from '../../common/testing/fake-redis';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { ErrorCode } from '../../common/errors/error-codes';
import { SUB_ACCOUNT_ENTITIES } from '../../common/testing/sub-accounts-kit';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { DividendSlots1724750000000 } from '../../database/migrations/1724750000000-DividendSlots';
import { SubAccounts1724820000000 } from '../../database/migrations/1724820000000-SubAccounts';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { RegionsService } from '../regions/regions.service';
import { Region } from '../regions/entities/region.entity';
import { SettingsService } from '../settings/settings.service';
import { SubAccountsCoreService } from '../sub-accounts/sub-accounts-core.service';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { DividendLockService } from './dividend-lock.service';
import { DividendSlotsService } from './dividend-slots.service';

/**
 * INV-S5 (client D1, D4): the 100-slot cap applies to EACH account, a sub-account like any other, nothing is rolled up to
 * the root, and it is independent of the 100-sub-account cap (neither cap changes the other). Real Postgres, real service.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('slots of sub-accounts (C4 INV-S5, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let core: SubAccountsCoreService;
  let slots: DividendSlotsService;
  const ADMIN = { id: randomUUID() } as unknown as AuthUser;
  const caps: Record<string, number | null> = { maxSlotsPerAccount: 100, maxTotalSlots: null, maxSubAccountsPerAccount: 100, maxSubAccountDepth: 20 };
  const settings = { get: async (k: string) => caps[k] ?? null } as unknown as SettingsService;
  const NOW = new Date('2026-11-15T03:00:00.000Z');

  const mkRoot = async () => {
    const id = randomUUID();
    await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, $2, 'x', 'BUYER')`, [id, `${id}@x.io`]);
    return id;
  };
  const sub = async (parent: string) =>
    (await core.createUnder(parent, { email: `${randomUUID()}@x.io`, passwordHash: 'h' }, 'ADMIN', { id: parent })).user.id;
  const set = (userId: string, n: number) => slots.setSlots(ADMIN, { userId, slots: n, reason: 'test' });
  const held = async (userId: string) =>
    Number((await ds.query(`SELECT slots FROM dividend_slot_entries WHERE user_id = $1 ORDER BY seq DESC LIMIT 1`, [userId]))[0]?.slots ?? 0);

  beforeAll(async () => {
    ds = await openScratchDb('t_slots_sub', { entities: SUB_ACCOUNT_ENTITIES, synchronize: true });
    const qr = ds.createQueryRunner();
    for (const m of [new DividendSlots1724750000000(), new SubAccounts1724820000000()]) await m.up(qr);
    await qr.release();
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei') ON CONFLICT DO NOTHING`);
    const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    core = new SubAccountsCoreService(
      ds,
      settings,
      new MlmClosureService(ds.getRepository(MlmClosure)),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      new RegionsService(ds.getRepository(Region)),
      audit as never,
      { emit: jest.fn(), emitAsync: jest.fn(async () => []) } as never,
      fakeRedis() as never,
    );
    slots = new DividendSlotsService(ds, settings, new DividendLockService(ds), audit as never);
    slots.now = () => NOW;
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_slots_sub');
  });

  it('root and each sub-account may hold 100 slots; 101 is refused for any of them; nothing rolls up to the root', async () => {
    const root = await mkRoot();
    const child = await sub(root);
    const grandchild = await sub(child);
    for (const id of [root, child, grandchild]) await set(id, 100); // 300 slots in one family: allowed
    for (const id of [root, child, grandchild]) {
      await expect(set(id, 101)).rejects.toMatchObject({ code: ErrorCode.DIVIDEND_SLOT_CAP_EXCEEDED });
      expect(await held(id)).toBe(100);
    }
  });

  it('the two caps are independent: a full owner (all sub-account slots used) can still be granted slots, and slots never use up sub-account capacity', async () => {
    caps.maxSubAccountsPerAccount = 2;
    try {
      const root = await mkRoot();
      const a = await sub(root);
      const b = await sub(root);
      await expect(sub(root)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
      // children cap reached: slots can still be granted to the owner and to its sub-accounts (no blocking)
      await set(root, 100);
      await set(a, 100);
      await set(b, 7);
      // 100 slots held everywhere: creating sub-accounts is still limited only by the children cap
      caps.maxSubAccountsPerAccount = 3;
      await sub(root);
      await expect(sub(root)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
      expect(await held(root)).toBe(100);
      // lowering the slot cap does not touch children and vice versa
      caps.maxSlotsPerAccount = 5;
      await expect(set(b, 8)).rejects.toMatchObject({ code: ErrorCode.DIVIDEND_SLOT_CAP_EXCEEDED });
      await set(b, 5);
      caps.maxSlotsPerAccount = 100;
    } finally {
      caps.maxSubAccountsPerAccount = 100;
    }
  });

  it('an unclaimed (PENDING_ACTIVATION) sub-account is not offered slots; after its holder claims it, it is', async () => {
    const root = await mkRoot();
    const pending = (await core.createUnder(root, { email: `${randomUUID()}@x.io`, passwordHash: 'h' }, 'OWNER', { id: root })).user.id;
    await expect(set(pending, 5)).rejects.toMatchObject({ code: ErrorCode.DIVIDEND_USER_NOT_FOUND });
    expect(await held(pending)).toBe(0);
    await core.claimPending(pending, 'h:own', 'RESET_OTP');
    await set(pending, 5);
    expect(await held(pending)).toBe(5);
  });
});
