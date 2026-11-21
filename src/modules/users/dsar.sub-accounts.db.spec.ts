import 'reflect-metadata';
import { fakeRedis } from '../../common/testing/fake-redis';
import { randomUUID } from 'crypto';
import { DsarRequestStatus, DsarRequestSource } from './entities/dsar-request.entity';
import { ErrorCode } from '../../common/errors/error-codes';
import { SUB_ACCOUNT_ENTITIES } from '../../common/testing/sub-accounts-kit';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { SubAccounts1724820000000 } from '../../database/migrations/1724820000000-SubAccounts';
import { checkSubAccountConsistency, consistencyViolations } from '../sub-accounts/sub-accounts-consistency';
import { DsarService } from './dsar.service';
import { DsarRequest } from './entities/dsar-request.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Product } from '../products/entities/product.entity';
import { ProductReviewReply } from '../reviews/entities/product-review-reply.entity';
import { ProductReview } from '../reviews/entities/product-review.entity';
import { Shop } from '../shops/entities/shop.entity';
import { PayoutRequest } from '../wallet/entities/payout-request.entity';
import { SubAccountsCoreService } from '../sub-accounts/sub-accounts-core.service';
import { SettingsService } from '../settings/settings.service';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { RegionsService } from '../regions/regions.service';
import { Region } from '../regions/entities/region.entity';
import { User } from './entities/user.entity';
import { DataSource } from 'typeorm';


/** C4: the DSAR erasure (a whole-entity save under a row lock) keeps the sub-account counter right. Real Postgres. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('DSAR execute and sub-accounts (C4, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let core: SubAccountsCoreService;
  let dsar: DsarService;
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const actor = randomUUID();

  const mkRoot = async () => {
    const id = randomUUID();
    await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, $2, 'x', 'BUYER')`, [id, `${id}@x.io`]);
    return id;
  };
  const sub = async (parent: string) =>
    (await core.createUnder(parent, { email: `${randomUUID()}@x.io`, passwordHash: 'h' }, 'OWNER', { id: parent })).user.id;
  const approved = async (userId: string) => {
    const r = await ds.getRepository(DsarRequest).save(
      ds.getRepository(DsarRequest).create({
        targetUserId: userId, createdBy: actor, source: DsarRequestSource.ADMIN_PROXY, status: DsarRequestStatus.APPROVED, note: null, approvedBy: actor, executedBy: null,
      }),
    );
    return r.id;
  };
  const counter = async (id: string) => Number((await ds.query('SELECT sub_account_count AS n FROM users WHERE id = $1', [id]))[0].n);

  beforeAll(async () => {
    ds = await openScratchDb('t_dsar_sub', {
      entities: [...SUB_ACCOUNT_ENTITIES, DsarRequest, Order, RmaRequest, Product, ProductReview, ProductReviewReply, Shop, PayoutRequest],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new SubAccounts1724820000000().up(qr);
    await qr.release();
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei') ON CONFLICT DO NOTHING`);
    core = new SubAccountsCoreService(
      ds,
      new SettingsService(ds, audit as never),
      new MlmClosureService(ds.getRepository(MlmClosure)),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      new RegionsService(ds.getRepository(Region)),
      audit as never,
      { emit: jest.fn(), emitAsync: jest.fn(async () => []) } as never,
      fakeRedis() as never,
    );
    dsar = new DsarService(
      ds.getRepository(DsarRequest), ds.getRepository(User), ds.getRepository(Order), ds.getRepository(RmaRequest),
      ds.getRepository(Shop), ds.getRepository(Wallet), ds.getRepository(PayoutRequest), ds,
      { revokeAllUserRefreshTokens: jest.fn() } as never, { dispatch: jest.fn() } as never, audit as never,
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_dsar_sub');
  });

  it('erasing a sub-account gives its slot back; erasing an owner that still has live sub-accounts is 409 and changes nothing', async () => {
    const owner = await mkRoot();
    const kid = await sub(owner);
    const kid2 = await sub(owner);
    expect(await counter(owner)).toBe(2);

    const ownerReq = await approved(owner);
    await expect(dsar.execute(actor, ownerReq)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_HAS_CHILDREN });
    const [o] = await ds.query('SELECT status, full_name, email FROM users WHERE id = $1', [owner]);
    expect(o.status).toBe('ACTIVE');
    expect((await ds.query('SELECT status FROM dsar_requests WHERE id = $1', [ownerReq]))[0].status).toBe('APPROVED');

    audit.info.mockClear();
    await dsar.execute(actor, await approved(kid));
    // I01: the erasure audit says whose slot was given back
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.dsar.execute',
        meta: expect.objectContaining({ targetUserId: kid, parentAccountId: owner, subAccountSlotReleased: true }),
      }),
    );
    expect(await counter(owner)).toBe(1);
    expect((await ds.query('SELECT status, email FROM users WHERE id = $1', [kid]))[0]).toMatchObject({ status: 'DELETED' });
    await dsar.execute(actor, await approved(kid2));
    expect(await counter(owner)).toBe(0);
    // now the owner can be erased
    await dsar.execute(actor, ownerReq);
    expect((await ds.query('SELECT status FROM users WHERE id = $1', [owner]))[0].status).toBe('DELETED');
    expect(consistencyViolations(await checkSubAccountConsistency(ds)).filter((v) => !v.startsWith('closure_vs_referrer'))).toEqual([]);
  });

  it('race: erasing an owner while a sub-account is created under it never leaves a live child under an erased owner', async () => {
    for (let i = 0; i < 15; i += 1) {
      const owner = await mkRoot();
      const req = await approved(owner);
      const [e, c] = await Promise.allSettled([dsar.execute(actor, req), sub(owner)]);
      expect([e.status, c.status].filter((s) => s === 'fulfilled').length).toBeGreaterThanOrEqual(1);
      const [row] = await ds.query('SELECT status, sub_account_count FROM users WHERE id = $1', [owner]);
      const live = Number((await ds.query(`SELECT COUNT(*) AS n FROM users WHERE parent_account_id = $1 AND status <> 'DELETED'`, [owner]))[0].n);
      expect(row.sub_account_count).toBe(live);
      if (row.status === 'DELETED') expect(live).toBe(0);
    }
  });
});
