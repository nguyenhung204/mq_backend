import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { OrderSalesEligibilityService } from '../shared/order-sales-eligibility.service';

@Injectable()
export class OrderSalesEligibilityJob {
  constructor(
    private readonly eligibility: OrderSalesEligibilityService,
    private readonly audit: AuditLogger,
  ) {}

  /** Hourly — mark DELIVERED orders past RMA window as sales-eligible. */
  @Cron('0 * * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async handle(): Promise<void> {
    try {
      const marked = await this.eligibility.processDue(100);
      if (marked > 0) {
        this.audit.info({
          action: 'order.sales_eligible.job',
          outcome: 'success',
          meta: { marked },
        });
      }
    } catch (err) {
      this.audit.error({
        action: 'order.sales_eligible.job',
        outcome: 'failure',
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
