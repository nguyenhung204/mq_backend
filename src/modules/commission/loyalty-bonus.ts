import { EntityManager } from 'typeorm';
import { LOYALTY_MONTHLY_THRESHOLD_TWD } from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { RmaStatus } from '../../common/constants/rma-status';
import { SettingsService } from '../settings/settings.service';
import { previousYearMonthUtc } from './money-alloc';
import { monthRangeSettlement, SETTLEMENT_IANA_TZ, wallClockSettlement } from './settlement-time';

/**
 * MQ-08 全勤獎. The chain of months is worked out from the orders every time, so a re-run, a refund or a switch off and
 * on needs no stored counter (users.consecutive_qualifying_months keeps its old data and is not used).
 */

/** First month that counts (the month the bonus was last switched on); null while it is off. */
export async function loyaltyStartMonth(settings: SettingsService): Promise<string | null> {
  if (!(await settings.get<boolean>('loyaltyBonusEnabled'))) return null;
  const at = await settings.lastEnabledAt('loyaltyBonusEnabled');
  if (!at) return null;
  const { y, m } = wallClockSettlement(at);
  return `${y}-${String(m).padStart(2, '0')}`;
}

/** SQL: what is left of an order's subtotal after the refunds already completed (a fully refunded order has status REFUNDED). */
export const keptSubtotalSql = (alias: string): string =>
  `(${alias}.subtotal - COALESCE((SELECT SUM(rr.refund_amount) FROM rma_requests rr
      WHERE rr.order_id = ${alias}.id AND rr.status = '${RmaStatus.COMPLETED}'), 0))`;

export interface QualifyingOrder {
  buyerId: string;
  yearMonth: string;
  orderId: string;
  subtotal: number;
}

/** Single orders that qualify a month (not refunded, what is left >= threshold), months `from`..`to` inclusive. */
export async function loyaltyQualifyingOrders(
  manager: EntityManager,
  from: string,
  to: string,
  buyerId?: string,
): Promise<QualifyingOrder[]> {
  const rows: Array<{ buyer_id: string; ym: string; id: string; subtotal: string }> = await manager.query(
    `SELECT o.buyer_id, to_char(timezone('${SETTLEMENT_IANA_TZ}', o.sales_eligible_at), 'YYYY-MM') AS ym, o.id, o.subtotal::text
       FROM orders o
      WHERE o.sales_eligible_at >= $1 AND o.sales_eligible_at < $2 AND o.status <> $3 AND ${keptSubtotalSql('o')} >= $4
        AND ($5::uuid IS NULL OR o.buyer_id = $5::uuid)`,
    [
      monthRangeSettlement(from).start,
      monthRangeSettlement(to).end,
      OrderStatus.REFUNDED,
      LOYALTY_MONTHLY_THRESHOLD_TWD,
      buyerId ?? null,
    ],
  );
  return rows.map((r) => ({ buyerId: r.buyer_id, yearMonth: r.ym, orderId: r.id, subtotal: Number(r.subtotal) }));
}

/** The unbroken run of qualifying months that ends at `yearMonth`, never reaching before `floor` (oldest first). */
export function loyaltyChain(qualified: { has(yearMonth: string): boolean }, floor: string, yearMonth: string): string[] {
  const chain: string[] = [];
  for (let m = yearMonth; m >= floor && qualified.has(m); m = previousYearMonthUtc(m)) chain.unshift(m);
  return chain;
}

export function nextYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}
