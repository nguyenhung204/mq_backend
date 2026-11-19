import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ORDER_REFUNDED_EVENT,
  OrderRefundedPayload,
} from '../../common/constants/order-events';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { CommissionLedgerService } from './commission-ledger.service';

/**
 * C1-1: a completed refund (full OR partial) reverses the order's commission
 * in proportion to the cumulative refunded amount. The payload only triggers;
 * the amounts are read from the database, so a duplicate event is a no-op.
 * Failures are audited and picked up again by the hourly sweep.
 */
@Injectable()
export class OrderRefundCommissionListener {
  constructor(
    private readonly commissions: CommissionLedgerService,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent(ORDER_REFUNDED_EVENT)
  async handle(payload: OrderRefundedPayload): Promise<void> {
    try {
      const r = await this.commissions.reconcileRefundForOrder(
        payload.orderId,
        payload.rmaId,
      );
      this.audit.info({
        action: 'commission.refund.reconcile',
        outcome: r.reversed > 0 || r.rows === 0 ? 'success' : 'denied',
        resourceType: 'order',
        resourceId: payload.orderId,
        meta: { rmaId: payload.rmaId ?? null, ...r },
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.audit.error({
        action: 'commission.refund.reconcile',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason,
      });
    }
  }
}
