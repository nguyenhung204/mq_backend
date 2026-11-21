import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { SETTLEMENT_IANA_TZ } from '../commission/settlement-time';
import { DividendSettlementService, SettlementRunResult } from './dividend-settlement.service';

/** Hourly at minute 11 (Asia/Taipei, like the other jobs): keep in sync with CRON_JOBS_REGISTRY ('dividend-auto-credit'). */
export const DIVIDEND_AUTO_CREDIT_CRON = '11 * * * *';

/**
 * C5: settles every locked, unfinished dividend quarter, oldest first, while the switch dividendAutoCreditEnabled is on. With the
 * switch off it returns at once and writes nothing. Safe to run from several instances at once: the snapshot is created under a
 * per-quarter advisory lock and each account is claimed with a conditional UPDATE. Per-region timing (C3b) is not built.
 */
@Injectable()
export class DividendAutoCreditJob {
  private running = false;

  constructor(
    private readonly settlements: DividendSettlementService,
    private readonly audit: AuditLogger,
  ) {}

  @Cron(DIVIDEND_AUTO_CREDIT_CRON, { timeZone: SETTLEMENT_IANA_TZ })
  async runScheduled(): Promise<void> {
    await this.run();
  }

  async run(): Promise<SettlementRunResult[]> {
    if (this.running) return [];
    this.running = true;
    try {
      return await this.settlements.runAll();
    } catch (err) {
      this.audit.error({
        action: 'admin.dividend.settlement.run',
        outcome: 'failure',
        reason: err instanceof Error ? err.message : String(err),
      });
      return [];
    } finally {
      this.running = false;
    }
  }
}
