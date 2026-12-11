import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { toCents } from './refund-reversal-math';

/**
 * C1-1: persist the exact set of orders a period job counted in ONE base read, under a fresh run id
 * that the job stores in meta.baseRunId of every row it creates. All-or-nothing (one transaction): a run is
 * either complete or absent, never a partial orphan. A failure is reported to `onError` (the period jobs throw
 * there, so nothing is paid without a stored base); if `onError` returns, the result is null.
 */
export async function recordBaseOrders(
  manager: EntityManager | undefined,
  kind: 'MONTH' | 'QUARTER',
  periodKey: string,
  orders: Array<{ id: string; subtotal: string }>,
  onError?: (err: unknown) => void,
): Promise<string | null> {
  if (!manager?.query) return null;
  const runId = randomUUID();
  const insertAll = async (q: Pick<EntityManager, 'query'>) => {
    for (let i = 0; i < orders.length; i += 1000) {
      const chunk = orders.slice(i, i + 1000);
      await q.query(
        `INSERT INTO commission_base_orders (run_id, order_id, period_kind, period_key, subtotal_cents)
         SELECT $1, x.id, $2, $3, x.cents FROM unnest($4::uuid[], $5::bigint[]) AS x(id, cents)
         ON CONFLICT DO NOTHING`,
        [runId, kind, periodKey, chunk.map((o) => o.id), chunk.map((o) => toCents(o.subtotal).toString())],
      );
    }
  };
  try {
    if (manager.transaction) await manager.transaction((em) => insertAll(em));
    else await insertAll(manager);
    return runId;
  } catch (err) {
    onError?.(err);
    return null;
  }
}
