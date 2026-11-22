import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { PAYOUT_ARMING_KEYS, SETTING_CHANGED_EVENT, SettingChangedEvent } from '../settings/settings.service';
import { isValidFromQuarterCode, fromQuarterCodeToKey } from './dividend-from-quarter';
import { AUTO_CREDIT_FROM_SETTING, AUTO_CREDIT_SETTING, DividendSettlementService } from './dividend-settlement.service';

/**
 * C5 (security S-M1): arming the payout is a single Super Admin action (client rule: full authority, self-approval allowed, with an audit
 * trail, no second approver). So every change of either setting that leaves the automatic credit ARMED (switch on and a first quarter set)
 * writes `admin.dividend.settlement.armed` with the actor, the first quarter and the quarters that would be settled, and a change that
 * takes it from armed to not armed writes `admin.dividend.settlement.disarmed`.
 */
@Injectable()
export class DividendArmingListener {
  constructor(
    private readonly settlements: DividendSettlementService,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent(SETTING_CHANGED_EVENT)
  async onSettingChanged(e: SettingChangedEvent): Promise<void> {
    if (!PAYOUT_ARMING_KEYS.has(e.key)) return;
    try {
      const after = await this.settlements.autoCreditState();
      // the state before this change: the other setting as it is now, this one as it was
      const beforeEnabled = e.key === AUTO_CREDIT_SETTING ? e.oldValue === true : after.enabled;
      const beforeFrom = e.key === AUTO_CREDIT_FROM_SETTING ? e.oldValue : after.fromQuarterCode;
      const beforeArmed = beforeEnabled && isValidFromQuarterCode(beforeFrom);
      const meta = {
        changedSetting: e.key,
        oldValue: e.oldValue,
        newValue: e.newValue,
        reasonGiven: e.reason,
        enabled: after.enabled,
        fromQuarter: after.fromQuarter,
        previousFromQuarter: isValidFromQuarterCode(beforeFrom) ? fromQuarterCodeToKey(beforeFrom) : null,
      };
      const who = { actorId: e.actorId, actorEmail: e.actorEmail ?? undefined };
      if (after.armed) {
        this.audit.warn({
          action: 'admin.dividend.settlement.armed',
          outcome: 'success',
          ...who,
          resourceType: 'system_setting',
          resourceId: e.key,
          reason: e.reason,
          meta: { ...meta, eligibleQuarters: await this.settlements.eligibleQuarters() },
        });
      } else if (beforeArmed) {
        this.audit.warn({
          action: 'admin.dividend.settlement.disarmed',
          outcome: 'success',
          ...who,
          resourceType: 'system_setting',
          resourceId: e.key,
          reason: e.reason,
          meta,
        });
      }
    } catch (err) {
      this.audit.error({
        action: 'admin.dividend.settlement.arming_audit_failed',
        outcome: 'failure',
        resourceType: 'system_setting',
        resourceId: e.key,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
