import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CommissionType } from '../../common/constants/commission.constants';
import {
  ORDER_REFUNDED_EVENT,
  OrderRefundedPayload,
} from '../../common/constants/order-events';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { CommissionLedgerService } from './commission-ledger.service';

@Injectable()
export class ReferralCommissionReversalListener {
  constructor(
    private readonly commissions: CommissionLedgerService,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent(ORDER_REFUNDED_EVENT)
  async handle(payload: OrderRefundedPayload): Promise<void> {
    try {
      const reversed = await this.commissions.reverseBySourceOrderIdempotent(
        payload.orderId,
        CommissionType.REFERRAL,
      );
      if (!reversed) {
        // Nothing was reversed: no active row, or a shortfall parked the row
        // (that case already wrote commission.reversal.failed). Do not log a
        // success without a ledger id.
        this.audit.info({
          action: 'commission.referral.reverse',
          outcome: 'denied',
          resourceType: 'order',
          resourceId: payload.orderId,
          reason: 'no_row_reversed',
        });
        return;
      }
      this.audit.info({
        action: 'commission.referral.reverse',
        outcome: 'success',
        resourceType: 'order',
        resourceId: payload.orderId,
        meta: { reversedLedgerId: reversed.id },
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.audit.error({
        action: 'commission.referral.reverse',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason,
      });
    }
  }
}
