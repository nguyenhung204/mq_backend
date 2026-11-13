import { PayoutStatus } from '../../../common/constants/payout-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import {
  PayoutNoSettlementsException,
  PayoutNotPendingException,
} from '../../../common/errors/domain.exceptions';
import { SellerPayoutItem } from '../entities/seller-payout-item.entity';
import { SellerPayout } from '../entities/seller-payout.entity';
import { SellerPayoutRepository } from './seller-payout.repository';

type Row = Record<string, any>;

/**
 * In-memory tables + a DataSource whose transactions are serialized (the
 * pessimistic lock) and commit-or-rollback on a deep copy, plus the real
 * unique index on seller_payout_items.settlement_id.
 */
function harness() {
  const locks: Array<{ table: string; mode: string }> = [];
  const tables: Record<string, Row[]> = {
    payout: [],
    item: [],
    settlement: [],
  };
  let seq = 0;
  const key = (e: unknown) =>
    e === SellerPayout ? 'payout' : e === SellerPayoutItem ? 'item' : 'settlement';
  const matches = (r: Row, where: Row) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && '_value' in v
        ? (v._value as unknown[]).includes(r[k])
        : r[k] === v,
    );
  let tail: Promise<unknown> = Promise.resolve();
  const dataSource: any = {
    transaction: (fn: (m: unknown) => Promise<unknown>) => {
      const run = tail.then(async () => {
        const draft: Record<string, Row[]> = JSON.parse(JSON.stringify(tables));
        const manager = {
          getRepository: (e: unknown) => {
            const t = key(e);
            return {
              find: async ({ where, lock }: any) => {
                if (lock) locks.push({ table: t, mode: lock.mode });
                return draft[t].filter((r) => matches(r, where));
              },
              findOne: async ({ where, lock }: any) => {
                if (lock) locks.push({ table: t, mode: lock.mode });
                return draft[t].find((r) => matches(r, where)) ?? null;
              },
              create: (x: Row) => ({ ...x }),
              save: async (x: Row) => {
                if (t === 'item' && draft.item.some((i) => i.settlementId === x.settlementId))
                  throw new Error('uq_payout_items_settlement');
                if (!x.id) x.id = `${t}-${++seq}`;
                const i = draft[t].findIndex((r) => r.id === x.id);
                if (i >= 0) draft[t][i] = { ...draft[t][i], ...x };
                else draft[t].push({ ...x });
                return draft[t].find((r) => r.id === x.id);
              },
              update: async (where: Row, patch: Row) => {
                draft[t].filter((r) => matches(r, where)).forEach((r) => Object.assign(r, patch));
              },
              delete: async (where: Row) => {
                draft[t] = draft[t].filter((r) => !matches(r, where));
              },
            };
          },
        };
        const out = await fn(manager);
        for (const k of Object.keys(tables)) tables[k] = draft[k];
        return out;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
  const repo = new SellerPayoutRepository({} as never, {} as never, dataSource);
  const seed = (n: number, status = SettlementStatus.PENDING_RECONCILE) => {
    for (let i = 1; i <= n; i++)
      tables.settlement.push({ id: `set-${i}`, orderId: `ord-${i}`, status });
  };
  const input = (ids: string[]) => ({
    shopId: 'shop-1',
    periodStart: new Date('2026-07-01'),
    periodEnd: new Date('2026-07-31'),
    grossRevenue: '100.00',
    platformFee: '10.00',
    shippingFee: '0.00',
    netAmount: '90.00',
    currency: 'TWD',
    createdByUserId: 'maker',
    items: ids.map((id) => ({ settlementId: id, orderId: `o-${id}`, amount: '50.00' })),
  });
  return { repo, tables, seed, input, locks };
}

// TypeORM's In() as understood by the fake
jest.mock('typeorm', () => {
  const actual = jest.requireActual('typeorm');
  return { ...actual, In: (v: unknown[]) => ({ _value: v }) };
});

describe('SellerPayoutRepository atomic slip lifecycle (M8)', () => {
  it('mutation guard: settlements and the slip are locked pessimistic_write', async () => {
    const h = harness();
    h.seed(1);
    const p = await h.repo.insertWithItems(h.input(['set-1']));
    expect(h.locks).toEqual([{ table: 'settlement', mode: 'pessimistic_write' }]);
    h.locks.length = 0;
    await h.repo.approvePending(p.id, 'c1');
    expect(h.locks).toEqual([{ table: 'payout', mode: 'pessimistic_write' }]);
    const p2 = await (async () => {
      h.tables.settlement.push({ id: 'set-9', orderId: 'o9', status: 'PENDING_RECONCILE' });
      return h.repo.insertWithItems(h.input(['set-9']));
    })();
    h.locks.length = 0;
    await h.repo.rejectPending(p2.id, 'c1', 'x');
    expect(h.locks).toEqual([{ table: 'payout', mode: 'pessimistic_write' }]);
  });

  it('approve does not flip a settlement VOIDED meanwhile to PAID_OUT', async () => {
    const h = harness();
    h.seed(2);
    const p = await h.repo.insertWithItems(h.input(['set-1', 'set-2']));
    h.tables.settlement[1].status = SettlementStatus.VOIDED;
    await h.repo.approvePending(p.id, 'c1');
    expect(h.tables.settlement.map((s) => s.status)).toEqual([
      SettlementStatus.PAID_OUT,
      SettlementStatus.VOIDED,
    ]);
  });

  it('create: payout + items + settlements INCLUDED happen together', async () => {
    const h = harness();
    h.seed(2);
    const p = await h.repo.insertWithItems(h.input(['set-1', 'set-2']));
    expect(p.status).toBe(PayoutStatus.PENDING);
    expect(h.tables.item).toHaveLength(2);
    expect(h.tables.settlement.map((s) => s.status)).toEqual([
      SettlementStatus.INCLUDED_IN_PAYOUT,
      SettlementStatus.INCLUDED_IN_PAYOUT,
    ]);
  });

  it('create fails midway: nothing is left behind (no orphan slip, settlements untouched)', async () => {
    const h = harness();
    h.seed(2);
    // first item will violate the unique index (settlement already slipped)
    h.tables.item.push({ id: 'old', settlementId: 'set-2', payoutId: 'x' });
    await expect(h.repo.insertWithItems(h.input(['set-1', 'set-2']))).rejects.toThrow(
      'uq_payout_items_settlement',
    );
    expect(h.tables.payout).toHaveLength(0);
    expect(h.tables.item).toHaveLength(1);
    expect(h.tables.settlement.every((s) => s.status === SettlementStatus.PENDING_RECONCILE)).toBe(true);
  });

  it('two concurrent creates on the same settlements: exactly one wins', async () => {
    const h = harness();
    h.seed(1);
    const r = await Promise.allSettled([
      h.repo.insertWithItems(h.input(['set-1'])),
      h.repo.insertWithItems(h.input(['set-1'])),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(
      PayoutNoSettlementsException,
    );
    expect(h.tables.payout).toHaveLength(1);
  });

  it('reject frees the settlements so they can be re-slipped', async () => {
    const h = harness();
    h.seed(2);
    const p = await h.repo.insertWithItems(h.input(['set-1', 'set-2']));
    const { payout, settlementIds } = await h.repo.rejectPending(p.id, 'checker', 'typo');
    expect(payout.status).toBe(PayoutStatus.REJECTED);
    expect(settlementIds.sort()).toEqual(['set-1', 'set-2']);
    expect(h.tables.item).toHaveLength(0);
    expect(h.tables.settlement.every((s) => s.status === SettlementStatus.PENDING_RECONCILE)).toBe(true);
    const again = await h.repo.insertWithItems(h.input(['set-1', 'set-2']));
    expect(again.status).toBe(PayoutStatus.PENDING);
    expect(h.tables.item).toHaveLength(2);
  });

  it('reject does not resurrect a settlement that was VOIDED (refund) meanwhile', async () => {
    const h = harness();
    h.seed(2);
    const p = await h.repo.insertWithItems(h.input(['set-1', 'set-2']));
    h.tables.settlement[1].status = SettlementStatus.VOIDED;
    await h.repo.rejectPending(p.id, 'checker', 'typo');
    expect(h.tables.settlement.map((s) => s.status)).toEqual([
      SettlementStatus.PENDING_RECONCILE,
      SettlementStatus.VOIDED,
    ]);
  });

  it('approve vs reject race: the loser gets PayoutNotPending, state is consistent', async () => {
    const h = harness();
    h.seed(1);
    const p = await h.repo.insertWithItems(h.input(['set-1']));
    const r = await Promise.allSettled([
      h.repo.approvePending(p.id, 'c1'),
      h.repo.rejectPending(p.id, 'c2', 'no'),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(
      PayoutNotPendingException,
    );
    const s = h.tables.settlement[0].status;
    const st = h.tables.payout[0].status;
    expect(
      (st === PayoutStatus.COMPLETED && s === SettlementStatus.PAID_OUT) ||
        (st === PayoutStatus.REJECTED && s === SettlementStatus.PENDING_RECONCILE),
    ).toBe(true);
  });
});
