import { MlmClosure } from '../../mlm/entities/mlm-closure.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { Shop } from '../../shops/entities/shop.entity';
import { PayoutRequest } from '../../wallet/entities/payout-request.entity';
import { WashTradingFlag } from './wash-trading-flag.entity';
import { WashTradingFlagService, accountFingerprint } from './wash-trading-flag.service';

type Closure = { ancestorId: string; descendantId: string; depth: number };

function setup(opts: {
  closure?: Closure[];
  shops?: Array<{ id: string; ownerId: string; bankInfo?: { accountNumber: string } | null }>;
  payouts?: Array<{ userId: string; bankInfo: { accountNumber: string } }>;
  rmas?: Array<{ buyerId: string; bankInfo: { accountNumber: string } }>;
}) {
  const closure = opts.closure ?? [];
  const shops = opts.shops ?? [{ id: 'shop-1', ownerId: 'seller' }];
  const payouts = opts.payouts ?? [];
  const rmas = opts.rmas ?? [];
  const inserted: Array<{ values: Record<string, unknown> }> = [];
  const existing = new Set<string>();

  const qb = (rows: (ids: string[]) => unknown[]) => {
    let ids: string[] = [];
    const q: any = {
      where: (_s: string, p: { ids?: string[]; userId?: string }) => {
        ids = p.ids ?? [p.userId as string];
        return q;
      },
      andWhere: () => q,
      getMany: async () => rows(ids),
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
          qb((ids) => closure.filter((c) => c.descendantId === ids[0] && c.depth > 0)),
      },
    ],
    [PayoutRequest, { createQueryBuilder: () => qb((ids) => payouts.filter((p) => ids.includes(p.userId))) }],
    [RmaRequest, { createQueryBuilder: () => qb((ids) => rmas.filter((r) => ids.includes(r.buyerId))) }],
    [WashTradingFlag, { findAndCount: jest.fn().mockResolvedValue([[], 0]) }],
  ]);
  const dataSource: any = {
    manager: { getRepository: (e: unknown) => repos.get(e) },
    getRepository: (e: unknown) => repos.get(e),
    createQueryBuilder: () => {
      let values: Record<string, unknown> = {};
      const q: any = {
        insert: () => q,
        into: () => q,
        values: (v: Record<string, unknown>) => ((values = v), q),
        orIgnore: () => q,
        returning: () => q,
        execute: async () => {
          const key = `${String(values.orderId)}|${String(values.rule)}`;
          if (existing.has(key)) return { raw: [] };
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
  return { svc, audit, inserted };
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
});
