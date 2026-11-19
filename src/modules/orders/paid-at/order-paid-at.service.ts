import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DomainException, OrderNotFoundException } from '../../../common/errors/domain.exceptions';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { periodKeyForInstant } from '../../commission/settlement-time';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { DividendLockService } from '../../dividend/dividend-lock.service';
import { dividendQuarterLocked } from '../../dividend/dividend.errors';
import { OrderPaidAtHistory } from '../entities/order-paid-at-history.entity';
import { Order } from '../entities/order.entity';

const invalid = (message: string, details?: unknown) =>
  new DomainException(ErrorCode.ORDER_PAID_AT_INVALID, message, HttpStatus.BAD_REQUEST, details);

/** The written date and time exist on the calendar (JS Date alone rolls 2026-02-30 over to 1 March). */
export function isRealCalendarDateTime(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(iso);
  if (!m) return false;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || sec > 59) return false;
  return d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

export interface PaidAtEditResult {
  orderId: string;
  oldPaidAt: string;
  newPaidAt: string;
  changed: boolean;
  /** Always false: paid_at is a record, it does not move eligibility, commissions or wallets (Q14 unanswered). */
  touchesSalesEligibility: false;
}

/**
 * C1-9 (client Q16): SUPER_ADMIN may correct the payment date of an order.
 *
 * ONLY `orders.paid_at` changes. `sales_eligible_at`, commissions, settlements, wallets and the
 * dividend base are NOT touched: which date drives them after an edit is Q14 and is unanswered.
 * The edit is refused when it would move the order across the boundary of a quarter that the
 * dividend lock (R8) already closed, so a closed quarter's paid-date membership never changes.
 * Every edit appends one immutable history row and one audit row.
 */
@Injectable()
export class OrderPaidAtService {
  /** Test seam. */
  now: () => Date = () => new Date();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly locks: DividendLockService,
    private readonly audit: AuditLogger,
  ) {}

  async edit(actor: AuthUser, orderId: string, paidAtIso: string, reason: string): Promise<PaidAtEditResult> {
    // an explicit offset (Z or +hh:mm) is required: a date-only or offset-less value would be read in
    // UTC / the server's zone, not Asia/Taipei, on an audited field
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/.test(paidAtIso)) {
      throw invalid('paidAt must be an ISO 8601 date-time with an explicit offset (Z or +hh:mm)');
    }
    const next = new Date(paidAtIso);
    if (Number.isNaN(next.getTime()) || !isRealCalendarDateTime(paidAtIso)) {
      throw invalid('paidAt is not a valid date-time');
    }
    const now = this.now();
    if (next.getTime() > now.getTime()) throw invalid('paidAt cannot be in the future');

    const result = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new OrderNotFoundException();
      if (!order.paidAt) throw invalid('The order has no payment date yet (it is not paid)');
      if (next.getTime() < order.createdAt.getTime()) {
        throw invalid('paidAt cannot be before the order was created', { orderCreatedAt: order.createdAt.toISOString() });
      }
      const old = new Date(order.paidAt);
      if (old.getTime() === next.getTime()) {
        return { order, old, changed: false };
      }

      const oldQuarter = periodKeyForInstant(old);
      const newQuarter = periodKeyForInstant(next);
      if (oldQuarter !== newQuarter) {
        for (const quarter of [oldQuarter, newQuarter]) {
          const state = await this.locks.state(quarter, now, manager);
          if (state.locked) throw dividendQuarterLocked(quarter, state.lockAt);
        }
      }

      await manager.update(Order, { id: order.id }, { paidAt: next });
      await manager.insert(OrderPaidAtHistory, {
        orderId: order.id,
        changedBy: actor.id,
        // statement time, not transaction start: a writer that waited on the row lock sorts after the one it waited for
        changedAt: () => 'clock_timestamp()',
        oldPaidAt: old,
        newPaidAt: next,
        reason,
      });
      return { order, old, changed: true };
    });

    if (result.changed) {
      this.audit.info({
        action: 'admin.order.paid_at.update',
        outcome: 'success',
        actorId: actor.id,
        resourceType: 'order',
        resourceId: orderId,
        reason,
        before: { paidAt: result.old.toISOString() },
        after: { paidAt: next.toISOString() },
      });
    }
    return {
      orderId,
      oldPaidAt: result.old.toISOString(),
      newPaidAt: (result.changed ? next : result.old).toISOString(),
      changed: result.changed,
      touchesSalesEligibility: false,
    };
  }

  async history(orderId: string) {
    const order = await this.dataSource.getRepository(Order).findOne({ where: { id: orderId }, select: ['id'] });
    if (!order) throw new OrderNotFoundException();
    const rows = await this.dataSource.getRepository(OrderPaidAtHistory).find({
      where: { orderId },
      order: { changedAt: 'DESC' },
    });
    return rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      changedBy: r.changedBy,
      changedAt: r.changedAt.toISOString(),
      oldPaidAt: r.oldPaidAt.toISOString(),
      newPaidAt: r.newPaidAt.toISOString(),
      reason: r.reason,
    }));
  }
}
