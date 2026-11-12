import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ORDER_SALES_ELIGIBLE_EVENT,
  OrderSalesEligiblePayload,
} from '../../common/constants/order-events';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { Order } from '../orders/entities/order.entity';
import { QUARTERLY_GLOBAL_POLICY_KEY } from './quarterly-global-fund.job';
import { SettlementBatch } from './entities/settlement-batch.entity';
import {
  periodKeyFromYearMonth,
  wallClockSettlement,
} from './settlement-time';

export const LATE_ORDER_AUDIT_ACTION = 'commission.late_order';
/** Keep in sync with MonthlyCommissionJob (SETTLEMENT_POLICY_KEY is module-private). */
const MONTHLY_POLICY_KEY = 'monthly-commission-v1';

/**
 * M3 (visibility only, no change to who gets paid): an order that becomes
 * sales-eligible AFTER the monthly (TEAM/LOYALTY) or quarterly (GLOBAL) batch of
 * the period containing its `sales_eligible_at` was COMPLETED is never picked up
 * by that batch. Record each such order as a DB audit entry and expose them to
 * admins read-only.
 */
@Injectable()
export class CommissionLateOrdersService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(SettlementBatch)
    private readonly batches: Repository<SettlementBatch>,
    @InjectRepository(AuditLog) private readonly auditLogs: Repository<AuditLog>,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent(ORDER_SALES_ELIGIBLE_EVENT)
  async handle(payload: OrderSalesEligiblePayload): Promise<void> {
    try {
      await this.recordIfLate(payload.orderId);
    } catch (err) {
      // visibility only: never break the sales-eligible flow
      this.audit.error({
        action: `${LATE_ORDER_AUDIT_ACTION}.record`,
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async recordIfLate(orderId: string): Promise<boolean> {
    const order = await this.orders.findOne({ where: { id: orderId } });
    if (!order?.salesEligibleAt) return false;

    const { y, m } = wallClockSettlement(order.salesEligibleAt);
    const yearMonth = `${y}-${String(m).padStart(2, '0')}`;
    const quarter = periodKeyFromYearMonth(yearMonth);

    const closed = await this.batches.find({
      where: [
        { periodYearMonth: yearMonth, policyKey: MONTHLY_POLICY_KEY, status: 'COMPLETED' },
        { periodYearMonth: quarter, policyKey: QUARTERLY_GLOBAL_POLICY_KEY, status: 'COMPLETED' },
      ],
    });
    if (!closed.length) return false;

    const monthlyClosed = closed.some((b) => b.policyKey === MONTHLY_POLICY_KEY);
    const quarterlyClosed = closed.some(
      (b) => b.policyKey === QUARTERLY_GLOBAL_POLICY_KEY,
    );
    this.audit.warn({
      action: LATE_ORDER_AUDIT_ACTION,
      outcome: 'success',
      resourceType: 'order',
      resourceId: order.id,
      reason: 'sales_eligible_in_closed_period',
      meta: {
        orderId: order.id,
        shopId: order.shopId,
        buyerId: order.buyerId,
        subtotal: order.subtotal,
        salesEligibleAt: order.salesEligibleAt.toISOString(),
        periodYearMonth: yearMonth,
        quarter,
        monthlyClosed,
        quarterlyClosed,
        // not paid by the closed batches: TEAM/LOYALTY (monthly) and/or GLOBAL (quarterly)
        missedBy: [
          ...(monthlyClosed ? ['TEAM', 'LOYALTY'] : []),
          ...(quarterlyClosed ? ['GLOBAL'] : []),
        ],
      },
    });
    return true;
  }

  /** Admin read: late orders, newest first; optional filter by month or quarter key. */
  async list(filter: { period?: string; limit?: number }) {
    const qb = this.auditLogs
      .createQueryBuilder('a')
      .where('a.action = :action', { action: LATE_ORDER_AUDIT_ACTION });
    if (filter.period?.trim()) {
      qb.andWhere(
        "(a.meta->>'periodYearMonth' = :p OR a.meta->>'quarter' = :p)",
        { p: filter.period.trim() },
      );
    }
    const rows = await qb
      .orderBy('a.ts', 'DESC')
      .take(Math.min(Math.max(filter.limit ?? 200, 1), 500))
      .getMany();
    const seen = new Set<string>();
    const data = rows
      .filter((r) => {
        const id = r.resourceId ?? r.id;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((r) => ({
        orderId: r.resourceId,
        recordedAt: r.ts.toISOString(),
        ...(r.meta ?? {}),
      }));
    return { message: 'Late orders retrieved', data };
  }
}
