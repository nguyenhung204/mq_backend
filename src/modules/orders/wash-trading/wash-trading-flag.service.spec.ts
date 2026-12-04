import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import { ForbiddenActionException } from '../../../common/errors/domain.exceptions';
import {
  clearRuntimePermissionOverrides,
  permissionOverrideKey,
  setRuntimePermissionOverrides,
} from '../../../common/rbac/role-permission.matrix';
import { MlmClosure } from '../../mlm/entities/mlm-closure.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { Shop } from '../../shops/entities/shop.entity';
import { User } from '../../users/entities/user.entity';
import { PayoutRequest } from '../../wallet/entities/payout-request.entity';
import { WashTradingFlag } from './wash-trading-flag.entity';
import { WashTradingFlagService, accountFingerprint } from './wash-trading-flag.service';

type Closure = { ancestorId: string; descendantId: string; depth: number };

function setup(opts: {
  closure?: Closure[];
  shops?: Array<{ id: string; ownerId: string; bankInfo?: { accountNumber: string } | null }>;
  payouts?: Array<{ userId: string; bankInfo: { accountNumber: string } }>;
  rmas?: Array<{ buyerId: string; bankInfo: { accountNumber: string } }>;
  /** C4: users that are sub-accounts (id -> owner / root) */
  subAccounts?: Array<{ id: string; parentAccountId: string; rootAccountId: string | null }>;
}) {
  const closure = opts.closure ?? [];
  const shops = opts.shops ?? [{ id: 'shop-1', ownerId: 'seller' }];
  const payouts = opts.payouts ?? [];
  const rmas = opts.rmas ?? [];
  const subAccounts = opts.subAccounts ?? [];
  const inserted: Array<{ values: Record<string, unknown> }> = [];
  const existing = new Set<string>();
  const selects: string[][] = [];
  const takes: number[] = [];
  const orderBys: string[] = [];

  const qb = (rows: (ids: string[]) => unknown[]) => {
    let ids: string[] = [];
    let skipN = 0;
    let takeN = Infinity;
    const q: any = {
      orderBy: (col: string, dir: string) => (orderBys.push(`${col} ${dir}`), q),
      skip: (n: number) => ((skipN = n), q),
      where: (_s: string, p: { ids?: string[]; userId?: string }) => {
        ids = p.ids ?? [p.userId as string];
        return q;
      },
      andWhere: () => q,
      select: (cols: string[]) => (selects.push(cols), q),
      take: (n: number) => (takes.push(n), (takeN = n), q),
      getMany: async () => rows(ids).slice(skipN, skipN + takeN),
    };
    return q;
  };
  const repos = new Map<unknown, unknown>([
    [
      Shop,
      {
        findOne: async ({ where }: { where: { id: string } }) =>
          shops.find((s) => s.id === where.id) ?? null,
        createQueryBuilder: () => qb((ids) => shops.filter((s) => ids.includes(s.ownerId))),
      },
    ],
    [
      MlmClosure,
      {
        findOne: async ({ where }: { where: { ancestorId: string; descendantId: string } }) =>
          closure.find(
            (c) => c.ancestorId === where.ancestorId && c.descendantId === where.descendantId,
          ) ?? null,
        createQueryBuilder: () =>
          qb((ids) => closure.filter((c) => ids.includes(c.descendantId) && c.depth > 0)),
      },
    ],
    [PayoutRequest, { createQueryBuilder: () => qb((ids) => payouts.filter((p) => ids.includes(p.userId))) }],
    [RmaRequest, { createQueryBuilder: () => qb((ids) => rmas.filter((r) => ids.includes(r.buyerId))) }],
    [User, { findOne: async ({ where }: { where: { id: string } }) => subAccounts.find((u) => u.id === where.id) ?? null }],
    [WashTradingFlag, { findAndCount: jest.fn().mockResolvedValue([[], 0]) }],
  ]);
  const dataSource: any = {
    manager: { getRepository: (e: unknown) => repos.get(e) },
    getRepository: (e: unknown) => repos.get(e),
    createQueryBuilder: () => {
      let values: Record<string, unknown> = {};
      let ignore = false;
      const q: any = {
        insert: () => q,
        into: () => q,
        values: (v: Record<string, unknown>) => ((values = v), q),
        orIgnore: () => ((ignore = true), q),
        returning: () => q,
        execute: async () => {
          const key = `${String(values.orderId)}|${String(values.rule)}`;
          if (existing.has(key)) {
            // like Postgres: ON CONFLICT DO NOTHING only when orIgnore() was used
            if (!ignore) throw new Error('duplicate key value violates unique constraint');
            return { raw: [] };
          }
          existing.add(key);
          inserted.push({ values });
          return { raw: [{ id: `f${inserted.length}`, ...values }] };
        },
      };
      return q;
    },
  };
  const audit = { warn: jest.fn(), error: jest.fn() };
  const svc = new WashTradingFlagService(dataSource, audit as never);
  return { svc, audit, inserted, selects, takes, orderBys };
}

const payload = { orderId: 'o1', buyerId: 'buyer', shopId: 'shop-1', subtotal: '3000.00' };
const link = (a: string, d: string, depth = 1): Closure => ({ ancestorId: a, descendantId: d, depth });

describe('WashTradingFlagService (N3, flags only)', () => {
  it('no relationship and no shared account: nothing is flagged', async () => {
    const { svc, audit, inserted } = setup({
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '1111222233' } }],
    });
    expect(await svc.check(payload)).toEqual([]);
    expect(inserted).toEqual([]);
    expect(audit.warn).not.toHaveBeenCalled();
  });

  it('(c) C4: nothing is flagged for a sub-account when the order only becomes sales-eligible (the flag follows a PAID referral)', async () => {
    const { svc, inserted } = setup({
      subAccounts: [{ id: 'buyer', parentAccountId: 'owner', rootAccountId: 'root' }],
    });
    expect(await svc.check(payload)).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('(c) C4: the credited sub-account referral raises SUB_ACCOUNT_REFERRAL + audit, once per order, nothing is blocked', async () => {
    const { svc, audit, inserted } = setup({
      subAccounts: [{ id: 'buyer', parentAccountId: 'owner', rootAccountId: 'root' }],
    });
    await svc.handleSubAccountReferral(payload);
    await svc.handleSubAccountReferral(payload); // a replay adds nothing
    expect(inserted).toHaveLength(1);
    expect(inserted[0].values).toMatchObject({
      orderId: 'o1',
      buyerId: 'buyer',
      sellerId: 'seller',
      rule: 'SUB_ACCOUNT_REFERRAL',
      details: { ownerAccountId: 'owner', rootAccountId: 'root' },
    });
    expect(audit.warn).toHaveBeenCalledTimes(1);
    expect(audit.warn).toHaveBeenCalledWith(
      expect.objectContaining({ meta: expect.objectContaining({ rule: 'SUB_ACCOUNT_REFERRAL' }) }),
    );
  });

  it('(c) C4: a buyer that is not a sub-account, an unknown shop and a failing lookup raise nothing and never throw', async () => {
    const plain = setup({});
    await plain.svc.handleSubAccountReferral(payload);
    expect(plain.inserted).toEqual([]);
    const noShop = setup({ shops: [], subAccounts: [{ id: 'buyer', parentAccountId: 'owner', rootAccountId: null }] });
    await noShop.svc.handleSubAccountReferral(payload);
    expect(noShop.inserted).toEqual([]);
    const own = setup({
      shops: [{ id: 'shop-1', ownerId: 'buyer' }],
      subAccounts: [{ id: 'buyer', parentAccountId: 'owner', rootAccountId: null }],
    });
    await own.svc.handleSubAccountReferral(payload); // buying from its own shop is still flagged
    expect(own.inserted[0].values.details).toEqual({ ownerAccountId: 'owner', rootAccountId: 'owner' });
  });

  it('(a) seller is in the buyer upline: REFERRAL_CHAIN_LINK flag + audit', async () => {
    const { svc, audit, inserted } = setup({ closure: [link('seller', 'buyer', 2)] });
    const out = await svc.check(payload);
    expect(out).toHaveLength(1);
    expect(inserted[0].values).toMatchObject({
      orderId: 'o1',
      buyerId: 'buyer',
      sellerId: 'seller',
      rule: 'REFERRAL_CHAIN_LINK',
      details: { sellerIsUplineOfBuyer: true, depth: 2 },
    });
    expect(audit.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'commission.wash_trading.flag',
        resourceId: 'o1',
        meta: expect.objectContaining({ rule: 'REFERRAL_CHAIN_LINK' }),
      }),
    );
  });

  it('(a) buyer is in the seller upline (loop) is flagged too', async () => {
    const { svc, inserted } = setup({ closure: [link('buyer', 'seller', 1)] });
    await svc.check(payload);
    expect(inserted[0].values.details).toMatchObject({ buyerIsUplineOfSeller: true });
  });

  it('(b) buyer payout account equals the seller shop account', async () => {
    const { svc, inserted, audit } = setup({
      shops: [{ id: 'shop-1', ownerId: 'seller', bankInfo: { accountNumber: '9704 1234-5678' } }],
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '970412345678' } }],
    });
    await svc.check(payload);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].values.rule).toBe('SHARED_BANK_ACCOUNT');
    expect(inserted[0].values.details).toEqual({
      matches: [{ userId: 'seller', party: 'SELLER', source: 'SHOP' }],
    });
    // no account number anywhere in what is stored or audited
    const text = JSON.stringify([inserted, audit.warn.mock.calls]);
    expect(text).not.toContain('970412345678');
    expect(text).not.toContain('9704');
  });

  it('(b) matches a seller upline payout account', async () => {
    const { svc, inserted } = setup({
      closure: [link('boss', 'seller', 1)],
      payouts: [
        { userId: 'buyer', bankInfo: { accountNumber: 'AB-123456' } },
        { userId: 'boss', bankInfo: { accountNumber: 'ab123456' } },
      ],
    });
    await svc.check(payload);
    expect(inserted[0].values.details).toEqual({
      matches: [{ userId: 'boss', party: 'SELLER_UPLINE', source: 'PAYOUT' }],
    });
  });

  it('(b) matches a buyer upline account', async () => {
    const { svc, inserted } = setup({
      closure: [link('up', 'buyer', 1)],
      payouts: [
        { userId: 'buyer', bankInfo: { accountNumber: '5555666677' } },
        { userId: 'up', bankInfo: { accountNumber: '5555666677' } },
      ],
    });
    await svc.check(payload);
    expect(inserted[0].values.details).toEqual({
      matches: [{ userId: 'up', party: 'BUYER_UPLINE', source: 'PAYOUT' }],
    });
  });

  it('(b) a buyer who only left bank details on an RMA is still compared', async () => {
    const { svc, inserted } = setup({
      shops: [{ id: 'shop-1', ownerId: 'seller', bankInfo: { accountNumber: '8888999900' } }],
      rmas: [{ buyerId: 'buyer', bankInfo: { accountNumber: '8888 9999 00' } }],
    });
    await svc.check(payload);
    expect(inserted[0].values.details).toEqual({
      matches: [{ userId: 'seller', party: 'SELLER', source: 'SHOP' }],
    });
  });

  it('F9/m2: queries select only needed columns, are capped, and a buyer with no account ends early', async () => {
    const withAcct = setup({
      closure: [link('boss', 'seller')],
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '5555666677' } }],
    });
    await withAcct.svc.check(payload);
    const flat = withAcct.selects.flat();
    expect(flat).toEqual(expect.arrayContaining(['p.userId', 'p.bankInfo', 's.ownerId', 's.bankInfo', 'r.buyerId', 'r.bankInfo', 'c.ancestorId', 'c.descendantId']));
    expect(withAcct.takes.every((n) => n === 500)).toBe(true);

    const none = setup({ closure: [link('boss', 'seller')] });
    await none.svc.check(payload);
    // only the buyer's three account queries ran: no upline, no party queries
    expect(none.selects).toHaveLength(3);
    expect(none.selects.flat()).not.toContain('c.ancestorId');
  });

  it('B80: a buyer who is in the seller upline is not compared against their own account', async () => {
    const { svc, inserted } = setup({
      closure: [link('buyer', 'seller', 1)],
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '4444555566' } }],
    });
    await svc.check(payload);
    expect(inserted.map((i) => i.values.rule)).toEqual(['REFERRAL_CHAIN_LINK']);
  });

  it('B84: a self-purchase never produces flags, even with matching accounts', async () => {
    const { svc, inserted } = setup({
      shops: [{ id: 'shop-1', ownerId: 'buyer', bankInfo: { accountNumber: '4444555566' } }],
      closure: [link('boss', 'buyer', 1)],
      payouts: [
        { userId: 'buyer', bankInfo: { accountNumber: '4444555566' } },
        { userId: 'boss', bankInfo: { accountNumber: '4444555566' } },
      ],
    });
    expect(await svc.check(payload)).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('F-R2-3/N-1: a matching account past the first 500 rows is still found (paged, ordered walk)', async () => {
    const many = Array.from({ length: 1200 }, (_, i) => ({
      userId: 'seller',
      bankInfo: { accountNumber: `ACCT-${String(i).padStart(6, '0')}` },
    }));
    many[1100] = { userId: 'seller', bankInfo: { accountNumber: '7777888899' } };
    const { svc, inserted, takes } = setup({
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '7777888899' } }, ...many],
    });
    await svc.check(payload);
    expect(inserted.map((i) => i.values.rule)).toEqual(['SHARED_BANK_ACCOUNT']);
    expect(takes.filter((n) => n === 500).length).toBeGreaterThanOrEqual(3);
  });

  it('N27: shops are paged too: the seller\'s 700th shop account still matches', async () => {
    const shops = Array.from({ length: 800 }, (_, i) => ({
      id: i === 0 ? 'shop-1' : `shop-x${i}`,
      ownerId: 'seller',
      bankInfo: { accountNumber: i === 700 ? '7777888899' : `ACCT-${String(i).padStart(6, '0')}` },
    }));
    const { svc, inserted } = setup({
      shops,
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '7777888899' } }],
    });
    await svc.check(payload);
    expect(inserted.map((i) => i.values.rule)).toEqual(['SHARED_BANK_ACCOUNT']);
  });

  it('N3-order: every paged account query is ordered by id (deterministic walk)', async () => {
    const { svc, orderBys } = setup({
      rmas: [{ buyerId: 'buyer', bankInfo: { accountNumber: '7777888899' } }],
      payouts: [{ userId: 'seller', bankInfo: { accountNumber: 'ACCT-000001' } }],
    });
    await svc.check(payload);
    expect(orderBys.sort()).toEqual(['p.id ASC', 'p.id ASC', 'r.id ASC', 's.id ASC', 's.id ASC'].sort());
  });

  it('F-R2-3: hitting the hard cap is audited, never silent', async () => {
    const huge = Array.from({ length: 5100 }, (_, i) => ({
      userId: 'seller',
      bankInfo: { accountNumber: `ACCT-${String(i).padStart(6, '0')}` },
    }));
    const { svc, audit } = setup({
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '7777888899' } }, ...huge],
    });
    await svc.check(payload);
    expect(audit.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'commission.wash_trading.cap_reached',
        meta: expect.objectContaining({ source: 'payout_requests', maxPages: 10 }),
      }),
    );
  });

  it('short or empty account numbers never match', async () => {
    const { svc, inserted } = setup({
      shops: [{ id: 'shop-1', ownerId: 'seller', bankInfo: { accountNumber: '123' } }],
      payouts: [{ userId: 'buyer', bankInfo: { accountNumber: '123' } }],
    });
    await svc.check(payload);
    expect(inserted).toEqual([]);
  });

  it('is idempotent per (order, rule): no duplicate row or audit on replay', async () => {
    const { svc, audit, inserted } = setup({ closure: [link('seller', 'buyer')] });
    await svc.check(payload);
    const second = await svc.check(payload);
    expect(second).toEqual([]);
    expect(inserted).toHaveLength(1);
    expect(audit.warn).toHaveBeenCalledTimes(1);
  });

  it('a buyer who owns the shop is skipped (already blocked at checkout)', async () => {
    const { svc, inserted } = setup({ shops: [{ id: 'shop-1', ownerId: 'buyer' }] });
    expect(await svc.check(payload)).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('the event handler never throws: a failure is audited, commission is unaffected', async () => {
    const { svc, audit } = setup({});
    jest.spyOn(svc, 'check').mockRejectedValueOnce(new Error('db down'));
    await expect(svc.handle(payload)).resolves.toBeUndefined();
    expect(audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'commission.wash_trading.check_failed', reason: 'db down' }),
    );
  });

  it('fingerprint normalises case and punctuation', () => {
    expect(accountFingerprint('97-04 1234')).toBe(accountFingerprint('970412 34'));
    expect(accountFingerprint('12345')).toBeNull();
    expect(accountFingerprint(null)).toBeNull();
  });

  describe('F8 service-level scope on the list', () => {
    afterEach(() => clearRuntimePermissionOverrides());
    const page = { page: 1, pageSize: 10 };

    it.each([
      [UserRole.ACCOUNTANT, false], // logic sheet #37: no audit data
      [UserRole.ADMIN, true],
      [UserRole.SUPER_ADMIN, true],
      [UserRole.SELLER, false],
      [UserRole.CS, false],
      [UserRole.WAREHOUSE, false],
      [UserRole.BUYER, false],
    ])('%s -> allowed=%s', async (role, ok) => {
      const { svc } = setup({});
      const call = svc.list({ roles: [role] }, page);
      if (ok) await expect(call).resolves.toBeDefined();
      else await expect(call).rejects.toBeInstanceOf(ForbiddenActionException);
    });

    it('a runtime override giving SELLER SHOP scope on VIEW_AUDIT_LOG still cannot read', async () => {
      setRuntimePermissionOverrides(
        new Map([[permissionOverrideKey(UserRole.SELLER, Permission.VIEW_AUDIT_LOG), PermissionScope.SHOP]]),
      );
      const { svc } = setup({});
      await expect(svc.list({ roles: [UserRole.SELLER] }, page)).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });
});
