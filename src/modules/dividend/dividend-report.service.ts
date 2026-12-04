import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RMA_WINDOW_DAYS } from '../../common/constants/order.constants';
import { ACTIVE_RMA_STATUSES } from '../../common/constants/rma-status';
import { isQuarterPeriodKey, quarterRangeSettlement } from '../commission/settlement-time';
import { assignSalesToIntervals, buildRateIntervals, calculateDividend, RateRow } from './dividend-calc';
import { DividendLockService } from './dividend-lock.service';
import { currentQuarter } from './dividend-quarter';
import { holdingsAt } from './dividend-slots';
import { SettingsService } from '../settings/settings.service';
import { DividendRatesService, taipeiToday, toRateRow } from './dividend-rates.service';
import { DividendSlotsService, loadEntryLites } from './dividend-slots.service';
import { dividendInvalid } from './dividend.errors';

export const REMAINDER_LABEL = 'khoản thu từ tính toán chênh lệch';

export const formatCents = (cents: number): string =>
  `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

const num = (v: string | null | undefined): number => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new RangeError('amount outside the safe integer range');
  return n;
};

/**
 * R2e: READ-ONLY quarter preview/report. The whole read runs in a
 * `SET TRANSACTION READ ONLY` snapshot transaction, so the database itself
 * refuses any write (INV2: nothing is written to wallet, ledger or orders).
 *
 * Sales base per order (cents) = total - shipping - completed (partial) refunds,
 * never below 0; with setting taxEnabled (C1-8) the tax is taken out of it, assuming
 * tax-inclusive prices: floor(base x 10000 / (10000 + tax bps)) per order. Orders counted: status DELIVERED with sales_eligible_at inside
 * the quarter (reward date, Asia/Taipei). CANCELLED / REFUNDED never qualify;
 * REFUND_APPROVED (refund pending) is left out and only counted in `excluded`.
 */
@Injectable()
export class DividendReportService {
  /** Test seam. */
  now: () => Date = () => new Date();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly locks: DividendLockService,
    private readonly slots: DividendSlotsService,
    private readonly rates: DividendRatesService,
    private readonly settings: SettingsService,
  ) {}

  async report(quarter: string) {
    if (!isQuarterPeriodKey(quarter)) throw dividendInvalid('quarter must look like 2026Q4', { field: 'quarter' });
    const now = this.now();
    const { start, end } = quarterRangeSettlement(quarter);
    const firstDay = taipeiToday(start);
    const lastDay = taipeiToday(new Date(end.getTime() - 1));

    // R8 for the report: once the quarter is locked its figures must not move, so only
    // refunds COMPLETED up to the lock instant are subtracted; later ones are shown apart.
    const lock = await this.locks.state(quarter, now);
    const cutoff = lock.locked ? lock.lockAt : null;
    // C1-8: read once so the whole report uses one rate (0 while taxEnabled is off)
    // a LOCKED quarter keeps the tax settings it had at its lock instant (like refunds, see cutoff)
    const taxBps = await this.settings.getDividendTaxRateBps(lock.locked ? lock.lockAt : undefined);

    const data = await this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      const rateRows: RateRow[] = (
        await manager.query(
          `SELECT id, seq::text AS seq, rate_bps, effective_date::text AS effective_date, reason, created_by, created_at
             FROM dividend_rates`,
        )
      ).map(toRateRow);
      const daily: Array<{ d: string; orders: string; base_cents: string; gross_cents: string; late_cents: string; late_orders: string }> = await manager.query(
        `SELECT to_char((o.sales_eligible_at AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d,
                COUNT(*)::text AS orders,
                SUM(CASE WHEN $4::int = 0 THEN GREATEST(ROUND(o.total * 100) - ROUND(o.shipping_fee * 100) - COALESCE(r.cents, 0), 0)
                         ELSE FLOOR(GREATEST(ROUND(o.total * 100) - ROUND(o.shipping_fee * 100) - COALESCE(r.cents, 0), 0) * 100 / (10000 + $4::int)) * 100 END)::text AS base_cents,
                SUM(GREATEST(ROUND(o.total * 100) - ROUND(o.shipping_fee * 100) - COALESCE(r.cents, 0), 0))::text AS gross_cents,
                SUM(COALESCE(r.late, 0))::text AS late_cents,
                COUNT(*) FILTER (WHERE COALESCE(r.late, 0) > 0)::text AS late_orders
           FROM orders o
           LEFT JOIN LATERAL (
             SELECT SUM(ROUND(x.refund_amount * 100)) FILTER (WHERE $3::timestamptz IS NULL OR x.status_changed_at <= $3::timestamptz) AS cents,
                    SUM(ROUND(x.refund_amount * 100)) FILTER (WHERE $3::timestamptz IS NOT NULL AND x.status_changed_at > $3::timestamptz) AS late
               FROM rma_requests x
              WHERE x.order_id = o.id AND x.status = 'COMPLETED'
           ) r ON TRUE
          WHERE o.sales_eligible_at >= $1 AND o.sales_eligible_at < $2 AND o.status = 'DELIVERED'
            -- MQ-01: a manual order back-dated into a quarter that was already locked does not move its figures
            AND ($3::timestamptz IS NULL OR o.manual_recorded_at IS NULL OR o.manual_recorded_at <= $3::timestamptz)
          GROUP BY 1 ORDER BY 1`,
        [start, end, cutoff, taxBps],
      );
      const pending: Array<{ n: string }> = await manager.query(
        `SELECT COUNT(*)::text AS n FROM orders
          WHERE sales_eligible_at >= $1 AND sales_eligible_at < $2 AND status = 'REFUND_APPROVED'`,
        [start, end],
      );
      // Spec 11/11 s2.4 "thưởng dự kiến": delivered orders still inside the return window (sales_eligible_at not set yet) whose
      // projected reward date (delivered_at + RMA_WINDOW_DAYS) falls in this quarter. A quarter that is already locked never
      // receives them, so nothing is projected for it.
      const provisional: Array<{ d: string; orders: string; base_cents: string }> = lock.locked
        ? []
        : await manager.query(
            `SELECT to_char(((o.delivered_at + make_interval(hours => $4::int * 24)) AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d,
                    COUNT(*)::text AS orders,
                    SUM(CASE WHEN $3::int = 0 THEN GREATEST(ROUND(o.total * 100) - ROUND(o.shipping_fee * 100) - COALESCE(r.cents, 0), 0)
                             ELSE FLOOR(GREATEST(ROUND(o.total * 100) - ROUND(o.shipping_fee * 100) - COALESCE(r.cents, 0), 0) * 100 / (10000 + $3::int)) * 100 END)::text AS base_cents
               FROM orders o
               LEFT JOIN LATERAL (
                 SELECT SUM(ROUND(x.refund_amount * 100)) AS cents FROM rma_requests x WHERE x.order_id = o.id AND x.status = 'COMPLETED'
               ) r ON TRUE
              -- the same gates as the real eligibility (OrderSalesEligibilityService.isEligibleCandidate): paid, delivered, no open return /
              -- refund request. 168 h (not a calendar day) = the UTC maths of rmaWindowEndsAt, whatever the session time zone.
              WHERE o.status = 'DELIVERED' AND o.sales_eligible_at IS NULL AND o.delivered_at IS NOT NULL AND o.paid_at IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM rma_requests a WHERE a.order_id = o.id AND a.status::text = ANY($5::text[]))
                AND o.delivered_at + make_interval(hours => $4::int * 24) >= $1 AND o.delivered_at + make_interval(hours => $4::int * 24) < $2
              GROUP BY 1 ORDER BY 1`,
            [start, end, taxBps, RMA_WINDOW_DAYS, [...ACTIVE_RMA_STATUSES]],
          );
      const entries = await loadEntryLites(manager, quarter);
      return { rateRows, daily, provisional, pendingRefundOrders: num(pending[0]?.n), entries };
    });

    const intervals = assignSalesToIntervals(
      data.daily.map((r) => ({ date: r.d, salesBaseCents: num(r.base_cents), orderCount: num(r.orders) })),
      buildRateIntervals(firstDay, lastDay, data.rateRows),
    );
    const holdings = [...holdingsAt(data.entries, quarter).values()].filter((h) => h.slots > 0);
    const calc = calculateDividend({
      intervals: intervals.map((i) => ({ rateBps: i.rateBps, salesBaseCents: i.salesBaseCents })),
      accounts: holdings.map((h) => ({ userId: h.userId, slots: h.slots })),
    });
    // "Dự kiến": what the orders still inside the return window would add if they all qualify. Display only: never written anywhere.
    const rows = (d: Array<{ d: string; orders: string; base_cents: string }>) =>
      d.map((r) => ({ date: r.d, salesBaseCents: num(r.base_cents), orderCount: num(r.orders) }));
    const provisionalIntervals = assignSalesToIntervals(rows(data.provisional), buildRateIntervals(firstDay, lastDay, data.rateRows));
    const withProvisional = calculateDividend({
      intervals: assignSalesToIntervals(
        [...rows(data.daily.map((r) => ({ d: r.d, orders: r.orders, base_cents: r.base_cents }))), ...rows(data.provisional)],
        buildRateIntervals(firstDay, lastDay, data.rateRows),
      ).map((i) => ({ rateBps: i.rateBps, salesBaseCents: i.salesBaseCents })),
      accounts: holdings.map((h) => ({ userId: h.userId, slots: h.slots })),
    });
    const provisionalBaseCents = provisionalIntervals.reduce((a, i) => a + i.salesBaseCents, 0);
    const users = await this.slots.userInfo(calc.shares.map((s) => s.userId));
    const closed = now.getTime() >= end.getTime();
    const salesBaseCents = intervals.reduce((a, i) => a + i.salesBaseCents, 0);
    const salesBaseBeforeTaxCents = data.daily.reduce((a, r) => a + num(r.gross_cents), 0);

    return {
      quarter,
      range: { start: start.toISOString(), end: end.toISOString(), firstDay, lastDay },
      /** quarter has ended; false = projection with the slots/rates known today */
      closed,
      /** R8: slot edits of this quarter are rejected */
      locked: lock.locked,
      lockAt: lock.lockAt.toISOString(),
      editWindowDays: lock.editWindowDays,
      currentQuarter: currentQuarter(now),
      rewardDateSource: 'orders.sales_eligible_at',
      /** C1-8: tax taken out of the sales base (settings taxEnabled / taxRatePercent); rateBps 0 = none */
      tax: { applied: taxBps > 0, rateBps: taxBps, ratePercent: taxBps / 100 },
      byRateInterval: intervals.map((iv, i) => ({
        from: iv.from,
        to: iv.to,
        rateBps: iv.rateBps,
        ratePercent: iv.rateBps / 100,
        rateId: iv.rateId,
        isDefaultRate: iv.rateId === null,
        orderCount: iv.orderCount,
        salesBaseCents: iv.salesBaseCents,
        poolCents: calc.intervalPoolCents[i],
      })),
      totals: {
        orderCount: intervals.reduce((a, i) => a + i.orderCount, 0),
        salesBaseCents,
        salesBase: formatCents(salesBaseCents),
        /** C1-8: base before tax was taken out (equal to salesBaseCents while tax is off) and what was taken out */
        salesBaseBeforeTaxCents,
        taxExcludedCents: salesBaseBeforeTaxCents - salesBaseCents,
        /** sum of the interval pools */
        rawPoolCents: calc.rawPoolCents,
        /** fund distributed: 0 when nobody holds a valid slot */
        poolCents: calc.poolCents,
        pool: formatCents(calc.poolCents),
        totalSlots: calc.totalSlots,
        distributedNtd: calc.shares.reduce((a, s) => a + s.shareNtd, 0),
      },
      byAccount: calc.shares
        .sort((a, b) => b.shareNtd - a.shareNtd || a.userId.localeCompare(b.userId))
        .map((s) => ({
          userId: s.userId,
          email: users.get(s.userId)?.email ?? null,
          fullName: users.get(s.userId)?.fullName ?? null,
          slots: s.slots,
          shareNtd: s.shareNtd,
        })),
      /** what flooring to whole NTD leaves: its own line, never silently dropped */
      remainder: {
        label: REMAINDER_LABEL,
        cents: calc.remainderCents,
        amount: formatCents(calc.remainderCents),
      },
      excluded: { pendingRefundOrders: data.pendingRefundOrders },
      /**
       * Spec 11/11 s2.4 (thuong du kien): NOT included in totals / byAccount above and never paid by itself. Delivered orders
       * still inside the RMA_WINDOW_DAYS-day return window whose projected reward date falls in this quarter, valued with
       * the same rates, tax and refunds as the real figures. A locked quarter has none.
       */
      provisional: {
        note: 'projection, not final: each order moves to the real figures when its return window ends, and drops out if it is cancelled or refunded',
        returnWindowDays: RMA_WINDOW_DAYS,
        orderCount: provisionalIntervals.reduce((a, i) => a + i.orderCount, 0),
        salesBaseCents: provisionalBaseCents,
        salesBase: formatCents(provisionalBaseCents),
        /** extra fund if every one of these orders qualifies: pool with them minus pool without */
        extraPoolCents: withProvisional.poolCents - calc.poolCents,
        extraPool: formatCents(withProvisional.poolCents - calc.poolCents),
        poolWithProvisionalCents: withProvisional.poolCents,
        poolWithProvisional: formatCents(withProvisional.poolCents),
      },
      /** Informational only, NOT applied to the pool: partial refunds completed after the quarter locked. */
      refundsAfterLock: {
        refundCents: data.daily.reduce((a, r) => a + num(r.late_cents), 0),
        refund: formatCents(data.daily.reduce((a, r) => a + num(r.late_cents), 0)),
        orderCount: data.daily.reduce((a, r) => a + num(r.late_orders), 0),
        appliedToPool: false,
      },
    };
  }
}
