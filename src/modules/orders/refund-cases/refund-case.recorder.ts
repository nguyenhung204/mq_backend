import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { NotificationType } from '../../../common/constants/notification-type';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { UserRole } from '../../../common/constants/user-role';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { OrderNotifyService } from '../shared/order-notify.service';
import { RefundCaseEvent } from './entities/refund-case-event.entity';
import { RefundCase } from './entities/refund-case.entity';
import {
  RefundCaseActorRole,
  RefundCaseEventKind as K,
  RefundCaseOnBehalfOf,
  RefundCaseSource,
  RefundCaseStatus as S,
} from './refund-case.constants';
import { overrideOnBehalfOf } from './refund-case-machine';
import {
  centsToDecimal,
  decimalToCents,
  displayCentsFor,
} from './refund-case-money';
import { wholeText } from '../../../common/money/money.util';

/** One committed-to-be state change of a case: what to audit and whom to notify once the transaction commits. */
export interface RefundCaseChange {
  caseId: string;
  orderId: string;
  shopId: string;
  buyerId: string;
  source: RefundCaseSource;
  kind: K;
  from: S | null;
  to: S;
  seq: number;
  actorId: string | null;
  actorRole: RefundCaseActorRole;
  onBehalfOf: RefundCaseOnBehalfOf | null;
  amountCents: string;
  currency: string;
  /** The same refund in the order's currency at its locked rate (both null without a snapshot). */
  displayCurrency: string | null;
  displayAmountCents: string | null;
  note: string | null;
  reference: string | null;
  orderCode?: string;
}

export interface Step {
  kind: K;
  to: S;
  actorId: string | null;
  actorRole: RefundCaseActorRole;
  onBehalfOf?: RefundCaseOnBehalfOf | null;
  note?: string | null;
  reference?: string | null;
}

/** ADMIN / SUPER_ADMIN of the given roles, else null. */
export function adminRoleOf(
  roles: readonly UserRole[],
): 'ADMIN' | 'SUPER_ADMIN' | null {
  if (roles.includes(UserRole.SUPER_ADMIN)) return 'SUPER_ADMIN';
  if (roles.includes(UserRole.ADMIN)) return 'ADMIN';
  return null;
}

/**
 * C2-1: the only writer of refund_cases / refund_case_events. Every method takes the caller's
 * EntityManager so a case change commits or rolls back together with the order / RMA change that
 * caused it. Audit and notifications are published AFTER commit from the returned changes.
 */
@Injectable()
export class RefundCaseRecorder {
  /** Test seam. */
  now: () => Date = () => new Date();

  constructor(
    private readonly audit: AuditLogger,
    private readonly notify: OrderNotifyService,
  ) {}

  async lock(manager: EntityManager, id: string): Promise<RefundCase | null> {
    return manager.findOne(RefundCase, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  private async lockBySource(
    manager: EntityManager,
    type: RefundCaseSource,
    id: string,
  ): Promise<RefundCase | null> {
    return manager.findOne(RefundCase, {
      where: { sourceType: type, sourceId: id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async isShopOwner(
    manager: EntityManager,
    shopId: string,
    userId: string,
  ): Promise<boolean> {
    const rows: Array<{ owner_id: string }> = await manager.query(
      'SELECT owner_id FROM shops WHERE id = $1',
      [shopId],
    );
    return rows[0]?.owner_id === userId;
  }

  /** Cancel of a paid order: one OPEN case beside the obligation. MOCK orders moved no real money: no case. */
  async ensureForCancel(
    manager: EntityManager,
    order: Order,
    obligationId: string,
    actorId: string | null,
  ): Promise<RefundCaseChange[]> {
    if (order.paymentMethod === PaymentMethod.MOCK) return [];
    return this.ensure(
      manager,
      order,
      RefundCaseSource.CANCEL,
      obligationId,
      order.total,
      actorId,
      'Order cancelled after payment',
    );
  }

  /** RMA whose refund is now owed (REFUND_PENDING). Idempotent on the RMA id. */
  async ensureForRma(
    manager: EntityManager,
    rma: RmaRequest,
    order: Order,
    actorId: string | null,
  ): Promise<RefundCaseChange[]> {
    if (order.paymentMethod === PaymentMethod.MOCK) return [];
    return this.ensure(
      manager,
      order,
      RefundCaseSource.RMA,
      rma.id,
      rma.refundAmount ?? order.total,
      actorId,
      'RMA refund owed',
    );
  }

  private async ensure(
    manager: EntityManager,
    order: Order,
    source: RefundCaseSource,
    sourceId: string,
    amount: string,
    actorId: string | null,
    note: string,
  ): Promise<RefundCaseChange[]> {
    const existing = await manager.findOne(RefundCase, {
      where: { sourceType: source, sourceId },
    });
    if (existing) return [];
    const cents = decimalToCents(amount);
    const totalCents = decimalToCents(order.total);
    const display = displayCentsFor({
      refundCents: cents,
      orderTotalCents: totalCents,
      displayTotal: order.displayTotal,
      fxRate: order.fxRate,
      displayCurrency: order.displayCurrency,
    });
    const inserted = await manager.insert(RefundCase, {
      orderId: order.id,
      sourceType: source,
      sourceId,
      shopId: order.shopId,
      buyerId: order.buyerId,
      amountCents: cents.toString(),
      currency: order.currency,
      displayCurrency: display == null ? null : order.displayCurrency,
      displayAmountCents: display == null ? null : display.toString(),
      fxRate: display == null ? null : order.fxRate,
      isPartial: cents < totalCents,
      status: S.OPEN,
      eventSeq: 1,
    });
    const caseId = (inserted.identifiers[0] as { id: string }).id;
    await manager.insert(RefundCaseEvent, {
      caseId,
      seq: 1,
      kind: K.CREATED,
      actorId,
      actorRole: 'SYSTEM',
      onBehalfOf: null,
      fromStatus: null,
      toStatus: S.OPEN,
      amountCents: cents.toString(),
      note,
      reference: null,
    });
    return [
      {
        caseId,
        orderId: order.id,
        shopId: order.shopId,
        buyerId: order.buyerId,
        source,
        kind: K.CREATED,
        from: null,
        to: S.OPEN,
        seq: 1,
        actorId,
        actorRole: 'SYSTEM',
        onBehalfOf: null,
        amountCents: cents.toString(),
        currency: order.currency,
        displayCurrency: display == null ? null : order.displayCurrency,
        displayAmountCents: display == null ? null : display.toString(),
        note,
        reference: null,
        orderCode: order.code,
      },
    ];
  }

  /**
   * Write one transition on a case the caller has LOCKED: update the row, append the event. A step into
   * BUYER_CONFIRMED is followed by the AUTO_CLOSE step in the same transaction.
   */
  async apply(
    manager: EntityManager,
    row: RefundCase,
    step: Step,
  ): Promise<RefundCaseChange[]> {
    const changes: RefundCaseChange[] = [];
    let current = row;
    let next: Step | null = step;
    while (next) {
      const seq = current.eventSeq + 1;
      const at = this.now();
      const patch: Partial<RefundCase> = { status: next.to, eventSeq: seq };
      // stamps describe the CURRENT round: moving back (dispute, reopen) clears what no longer holds,
      // the event history keeps the past
      if (next.to === S.OPEN) {
        patch.sellerMarkedAt = null;
        patch.sellerReference = null;
        patch.disputedAt = null;
      }
      if (next.to === S.SELLER_MARKED_PAID) {
        patch.sellerMarkedAt = at;
        patch.sellerReference = next.reference ?? null;
        patch.disputedAt = null;
      }
      if (next.to === S.BUYER_DISPUTED) patch.disputedAt = at;
      // a finished round (confirmed / closed) is no longer "disputed"; the event history keeps the dispute
      if (next.to === S.BUYER_CONFIRMED || next.to === S.CLOSED)
        patch.disputedAt = null;
      if (next.to === S.BUYER_CONFIRMED) patch.buyerConfirmedAt = at;
      else if (next.to !== S.CLOSED) patch.buyerConfirmedAt = null;
      patch.closedAt = next.to === S.CLOSED ? at : null;
      await manager.insert(RefundCaseEvent, {
        caseId: current.id,
        seq,
        kind: next.kind,
        actorId: next.actorId,
        actorRole: next.actorRole,
        onBehalfOf: next.onBehalfOf ?? null,
        fromStatus: current.status,
        toStatus: next.to,
        amountCents: current.amountCents,
        note: next.note ?? null,
        reference: next.reference ?? null,
      });
      await manager.update(RefundCase, { id: current.id }, patch);
      changes.push({
        caseId: current.id,
        orderId: current.orderId,
        shopId: current.shopId,
        buyerId: current.buyerId,
        source: current.sourceType,
        kind: next.kind,
        from: current.status,
        to: next.to,
        seq,
        actorId: next.actorId,
        actorRole: next.actorRole,
        onBehalfOf: next.onBehalfOf ?? null,
        amountCents: current.amountCents,
        currency: current.currency,
        displayCurrency: current.displayCurrency,
        displayAmountCents: current.displayAmountCents,
        note: next.note ?? null,
        reference: next.reference ?? null,
      });
      current = Object.assign(new RefundCase(), current, patch);
      next =
        next.to === S.BUYER_CONFIRMED
          ? {
              kind: K.AUTO_CLOSE,
              to: S.CLOSED,
              actorId: null,
              actorRole: 'SYSTEM',
              note: 'Case closed',
            }
          : null;
    }
    return changes;
  }

  // ── RMA mirror: the RMA workflow stays the money truth, the case follows it in the same transaction ──

  /** RMA REFUND_PENDING -> REFUND_SENT. `ownerActor` is true when the actor is the shop owner. */
  async syncRmaSent(
    manager: EntityManager,
    rma: RmaRequest,
    actor: { id: string; roles: readonly UserRole[]; isShopOwner: boolean },
    note: string | null,
  ): Promise<RefundCaseChange[]> {
    const changes: RefundCaseChange[] = [];
    const order = await manager.findOne(Order, { where: { id: rma.orderId } });
    if (order)
      changes.push(...(await this.ensureForRma(manager, rma, order, actor.id)));
    const row = await this.lockBySource(manager, RefundCaseSource.RMA, rma.id);
    if (!row) return changes;
    if (row.status !== S.OPEN && row.status !== S.BUYER_DISPUTED)
      return changes;
    const admin = actor.isShopOwner ? null : adminRoleOf(actor.roles);
    const step: Step = actor.isShopOwner
      ? {
          kind: K.SELLER_MARK_PAID,
          to: S.SELLER_MARKED_PAID,
          actorId: actor.id,
          actorRole: 'SELLER',
          note,
        }
      : admin
        ? {
            kind: K.ADMIN_OVERRIDE,
            to: S.SELLER_MARKED_PAID,
            actorId: actor.id,
            actorRole: admin,
            onBehalfOf: 'SELLER',
            note: note ?? 'Forced from the RMA workflow',
          }
        : {
            kind: K.RMA_SYNC,
            to: S.SELLER_MARKED_PAID,
            actorId: actor.id,
            actorRole: 'STAFF',
            onBehalfOf: 'SELLER',
            note,
          };
    changes.push(
      ...(await this.apply(manager, row, {
        ...step,
        reference: rma.refundProofUrl ? 'RMA transfer proof uploaded' : null,
      })),
    );
    return changes;
  }

  /** RMA -> COMPLETED: the buyer confirmed (or staff forced it): the case confirms and closes. */
  async syncRmaCompleted(
    manager: EntityManager,
    rma: RmaRequest,
    order: Order,
    actor: { id: string | null; roles: readonly UserRole[] },
    note: string | null,
  ): Promise<RefundCaseChange[]> {
    const changes: RefundCaseChange[] = [];
    if (order.paymentMethod === PaymentMethod.MOCK) return changes;
    changes.push(...(await this.ensureForRma(manager, rma, order, actor.id)));
    const row = await this.lockBySource(manager, RefundCaseSource.RMA, rma.id);
    if (!row || row.status === S.CLOSED) return changes;
    const isBuyer = actor.id != null && actor.id === row.buyerId;
    const admin = isBuyer ? null : adminRoleOf(actor.roles);
    const step: Step = isBuyer
      ? {
          kind: K.BUYER_CONFIRM,
          to: S.BUYER_CONFIRMED,
          actorId: actor.id,
          actorRole: 'BUYER',
          note,
        }
      : admin
        ? {
            kind: K.ADMIN_OVERRIDE,
            to: S.BUYER_CONFIRMED,
            actorId: actor.id,
            actorRole: admin,
            onBehalfOf: overrideOnBehalfOf(S.BUYER_CONFIRMED),
            note: note ?? 'RMA force-completed',
          }
        : {
            // neither the buyer nor an admin (service-level callers only): recorded as a sync, never as the buyer
            kind: K.RMA_SYNC,
            to: S.BUYER_CONFIRMED,
            actorId: actor.id,
            actorRole: actor.id ? 'STAFF' : 'SYSTEM',
            onBehalfOf: null,
            note: note ?? 'RMA completed',
          };
    changes.push(...(await this.apply(manager, row, step)));
    return changes;
  }

  // ── after commit ──

  /** Audit (one row per state change) and the in-app notifications of C2-2. Never throws. */
  async publish(changes: readonly RefundCaseChange[]): Promise<void> {
    for (const c of changes) {
      // the change is committed (event row + deferred trigger are the durable record): an audit failure
      // here must never fail the request that already succeeded
      try {
        this.recordAudit(c);
      } catch (err) {
        this.auditFailures += 1;
        void err;
      }
    }
    for (const c of changes) {
      try {
        await this.notifyOne(c);
      } catch {
        // the change is committed; a failed notification must not hide it
      }
    }
  }

  /** Audit rows that could not be handed to the logger since process start (metric). */
  auditFailures = 0;

  private recordAudit(c: RefundCaseChange): void {
    this.audit.info({
      action: `order.refund_case.${c.kind === K.CREATED ? 'open' : c.kind.toLowerCase()}`,
      outcome: 'success',
      actorId: c.actorId,
      resourceType: 'refund_case',
      resourceId: c.caseId,
      reason: c.note ?? undefined,
      before: c.from ? { status: c.from } : null,
      after: { status: c.to },
      meta: {
        seq: c.seq,
        orderId: c.orderId,
        shopId: c.shopId,
        buyerId: c.buyerId,
        source: c.source,
        actorRole: c.actorRole,
        onBehalfOf: c.onBehalfOf,
        amount: centsToDecimal(c.amountCents),
        currency: c.currency,
        reference: c.reference,
      },
    });
  }

  private async notifyOne(c: RefundCaseChange): Promise<void> {
    // notices speak the order's currency, from the stored figures the case screen shows
    const amount =
      c.displayCurrency && c.displayAmountCents != null
        ? `${wholeText(centsToDecimal(c.displayAmountCents))} ${c.displayCurrency}`
        : `${wholeText(centsToDecimal(c.amountCents))} ${c.currency}`;
    const meta = {
      refundCaseId: c.caseId,
      orderId: c.orderId,
      shopId: c.shopId,
      // the web renders its own translated text: it needs the figure from here
      refundAmount: amount,
    };
    // the RMA workflow already notifies its own parties; only cancel cases get the owner / buyer notices
    if (
      c.to === S.OPEN &&
      c.kind === K.CREATED &&
      c.source === RefundCaseSource.CANCEL
    ) {
      await this.notify.toShopOwner(
        c.shopId,
        'Refund to transfer',
        `A cancelled paid order${c.orderCode ? ` (${c.orderCode})` : ''} needs a refund of ${amount} to the buyer. Transfer it outside the app, then mark it paid.`,
        NotificationType.REFUND_CASE_OPENED,
        meta,
      );
    } else if (
      c.to === S.SELLER_MARKED_PAID &&
      c.source === RefundCaseSource.CANCEL
    ) {
      await this.notify.toUser(
        c.buyerId,
        'Refund transferred',
        `The seller marked your refund of ${amount} as transferred. Please confirm when you receive it.`,
        NotificationType.REFUND_CASE_MARKED_PAID,
        meta,
      );
    } else if (c.to === S.BUYER_DISPUTED && c.kind === K.BUYER_DISPUTE) {
      await this.notify.dispatch({
        type: NotificationType.REFUND_CASE_DISPUTED,
        meta,
        context: {
          shopId: c.shopId,
          buyerId: c.buyerId,
          title: 'Refund not received',
          body: `A buyer reports that the refund of ${amount} marked as transferred did not arrive.`,
        },
      });
    }
  }
}
