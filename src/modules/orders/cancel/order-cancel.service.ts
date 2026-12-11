import { randomUUID } from 'crypto';
import { staleBillSince } from '../shared/stale-bill-clock';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  canCancelOrderStatus,
  OrderStatus,
  REFUND_OBLIGATION_ORDER_STATUSES,
} from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import { Permission } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import {
  OrderNotCancellableException,
  OrderNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { MailService } from '../../../infra/mail/mail.service';
import { UsersService } from '../../users/users.service';
import { Order } from '../entities/order.entity';
import { OrderRefundObligation } from '../entities/order-refund-obligation.entity';
import { RefundCaseChange, RefundCaseRecorder } from '../refund-cases/refund-case.recorder';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderItemRepository } from '../shared/order-item.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { OrderStockService } from '../shared/order-stock.service';
import { formatPayable } from '../shared/payable-amount';
import { OrderRepository } from '../shared/order.repository';
import { OrdersService } from '../orders.service';

@Injectable()
export class OrderCancelService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly stock: OrderStockService,
    private readonly ordersService: OrdersService,
    private readonly access: OrderAccessService,
    private readonly usersService: UsersService,
    private readonly orderNotify: OrderNotifyService,
    private readonly mailService: MailService,
    private readonly audit: AuditLogger,
    private readonly refundCases: RefundCaseRecorder,
  ) {}

  async cancelAsActor(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
  ) {
    return this.cancel(actorId, actorRoles, orderId, reason, {
      adminPath: false,
    });
  }

  /** Admin/CS force-cancel — still notifies buyer (in-app + email). */
  async cancelAsAdmin(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
  ) {
    this.access.requireReviewScope(actorRoles, Permission.CANCEL_ORDER);
    return this.cancel(actorId, actorRoles, orderId, reason, {
      adminPath: true,
    });
  }

  /**
   * Cron / system auto-cancel unpaid PENDING.
   * Returns false if order missing, no longer PENDING, or a bill arrived.
   */
  async cancelExpiredPending(
    orderId: string,
    reason: string,
  ): Promise<boolean> {
    const updated = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order || order.status !== OrderStatus.PENDING) {
        return null;
      }
      // M10/M11: the candidate list was read before the lock. A bill uploaded
      // (or purged) in between means the order is no longer "unpaid, no bill".
      if (
        order.paymentProofUrl ||
        order.paymentFirstProofAt ||
        order.paymentProofPurgedAt ||
        order.manualCompletedAt
      ) {
        return null;
      }
      return this.releaseAndMarkCancelled(order, reason, null, manager);
    });
    if (!updated) return false;
    await this.notifyCancelled(updated, reason);
    return true;
  }

  private async cancel(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
    opts: { adminPath: boolean },
  ) {
    this.access.requirePermission(actorRoles, Permission.CANCEL_ORDER);

    const trimmedReason = reason?.trim() ?? '';
    if (trimmedReason.length < 3) {
      throw new BadRequestException('A cancellation reason is required');
    }

    const existing = await this.orderRepo.findById(orderId);
    if (!existing) throw new OrderNotFoundException();
    await this.access.hideFromStrangers(actorId, actorRoles, existing, new OrderNotFoundException());

    if (!opts.adminPath) {
      await this.access.assertResourceAccess({
        actorId,
        actorRoles,
        permission: Permission.CANCEL_ORDER,
        buyerId: existing.buyerId,
        shopId: existing.shopId,
        allowApprove: true,
      });
    } else {
      // N1: the admin path skips the resource check above; a staff member bound to another shop is still refused
      await this.access.assertStaffShopConfinement(
        actorId,
        actorRoles,
        existing.shopId,
      );
    }

    // M9: buyer/seller may cancel PENDING only; staff may also cancel
    // PAID / CONFIRMED / PACKED (never SHIPPED or later).
    const isStaff =
      opts.adminPath ||
      this.access.hasReviewScope(actorRoles, Permission.CANCEL_ORDER);
    this.assertCancellable(existing.status, isStaff);

    const caseChanges: RefundCaseChange[] = [];
    const { updated, refundObligation } = await this.dataSource.transaction(
      async (manager) => {
        const order = await manager.findOne(Order, {
          where: { id: orderId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!order) throw new OrderNotFoundException();
        this.assertCancellable(order.status, isStaff);
        const fromStatus = order.status;
        const saved = await this.releaseAndMarkCancelled(
          order,
          trimmedReason,
          actorId,
          manager,
          caseChanges,
        );
        return {
          updated: saved,
          refundObligation: REFUND_OBLIGATION_ORDER_STATUSES.includes(
            fromStatus,
          ),
        };
      },
    );

    // C2: audit row + owner notice of the refund case opened in the transaction above (soft-fail)
    await this.refundCases.publish(caseChanges);

    // Buyer self-cancel: skip the buyer target. Seller/Admin cancel: email buyer.
    const emailBuyer = opts.adminPath || actorId !== updated.buyerId;
    await this.notifyCancelled(updated, trimmedReason, {
      skipUserId: actorId,
      emailBuyer,
      refundOwed: refundObligation,
    });

    this.audit.info({
      action: opts.adminPath ? 'admin.order.cancel' : 'order.cancel',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: updated.id,
      meta: {
        reason: trimmedReason,
        shopId: updated.shopId,
        refundObligation,
      },
    });
    if (refundObligation) {
      this.audit.info({
        action: 'order.refund_obligation.open',
        outcome: 'success',
        actorId,
        resourceType: 'order',
        resourceId: updated.id,
        meta: {
          amount: updated.total,
          currency: updated.currency,
          shopId: updated.shopId,
          buyerId: updated.buyerId,
        },
      });
    }

    return {
      message: 'Order cancelled successfully',
      data: await this.ordersService.toDetailView(updated),
    };
  }

  /**
   * R5: auto-cancel a PENDING order whose bill the seller left unhandled. The candidate
   * was read before the lock, so everything is re-checked on the locked row: still PENDING,
   * bill still present and its clock (stale-bill-clock.ts) at or before `firstProofBefore`, not purged, no
   * seller rejection. Stock is released in the same transaction as the status change, and
   * a second call finds CANCELLED and does nothing (no double release). Returns whether
   * this call cancelled the order.
   */
  async cancelStaleBill(
    orderId: string,
    firstProofBefore: Date,
    thresholdDays: number,
  ): Promise<boolean> {
    const reason = `Auto-cancelled: payment proof not handled by the seller for ${thresholdDays} days`;
    const updated = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order || order.status !== OrderStatus.PENDING) return null;
      if (
        !order.paymentProofUrl ||
        !staleBillSince(order) ||
        staleBillSince(order)!.getTime() > firstProofBefore.getTime() ||
        order.paymentProofPurgedAt ||
        order.paymentRejectedReason ||
        order.manualCompletedAt
      ) {
        return null;
      }
      return this.releaseAndMarkCancelled(order, reason, null, manager);
    });
    if (!updated) return false;

    this.audit.info({
      action: 'order.auto_cancel_stale_bill',
      outcome: 'success',
      resourceType: 'order',
      resourceId: updated.id,
      meta: {
        shopId: updated.shopId,
        buyerId: updated.buyerId,
        thresholdDays,
        firstProofAt: updated.paymentFirstProofAt?.toISOString() ?? null,
        waitingSince: staleBillSince(updated)?.toISOString() ?? null,
        total: updated.total,
        currency: updated.currency,
      },
    });
    try {
      await this.notifyCancelled(updated, reason);
    } catch (err) {
      // the cancel is committed; a failed notification must not undo or hide it
      this.audit.error({
        action: 'order.auto_cancel_stale_bill.notify',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: updated.id,
        reason: 'Failed to notify parties of the stale-bill auto-cancel',
        err,
      });
    }
    return true;
  }

  private assertCancellable(status: OrderStatus, isStaff: boolean): void {
    if (canCancelOrderStatus(status, isStaff)) return;
    const paidStage = REFUND_OBLIGATION_ORDER_STATUSES.includes(status);
    throw new OrderNotCancellableException(
      paidStage && !isStaff
        ? 'This order is already paid; only customer support can cancel it. Please contact support.'
        : undefined,
    );
  }

  private async releaseAndMarkCancelled(
    order: Order,
    reason: string,
    actorId: string | null,
    manager: EntityManager,
    caseChanges?: RefundCaseChange[],
  ): Promise<Order> {
    const fromStatus = order.status;
    const items = await this.itemRepo.findByOrderId(order.id, manager);
    await this.stock.release(
      items.map((i) => ({
        variantId: i.variantId,
        warehouseId: i.warehouseId,
        quantity: i.quantity,
      })),
      manager,
    );

    order.status = OrderStatus.CANCELLED;
    order.cancelReason = reason;
    const saved = await this.orderRepo.save(order, manager);

    // M9: the buyer already paid the seller off-platform. Record the refund
    // owed (one row per order, unique on order_id) in the same transaction.
    if (REFUND_OBLIGATION_ORDER_STATUSES.includes(fromStatus)) {
      const obligationId = randomUUID();
      await manager.insert(OrderRefundObligation, {
        id: obligationId,
        orderId: saved.id,
        amount: saved.total,
        currency: saved.currency,
        reason,
        createdBy: actorId,
      });
      // C2-1: the tracking case for this obligation, in the same transaction (no case for MOCK orders)
      caseChanges?.push(
        ...(await this.refundCases.ensureForCancel(
          manager,
          saved,
          obligationId,
          actorId,
        )),
      );
    }

    await this.historyRepo.insert(
      {
        orderId: saved.id,
        fromStatus,
        toStatus: OrderStatus.CANCELLED,
        actorId,
        note: reason,
      },
      manager,
    );
    return saved;
  }

  private async notifyCancelled(
    order: Order,
    reason: string,
    opts?: {
      skipUserId?: string | null;
      emailBuyer?: boolean;
      refundOwed?: boolean;
    },
  ): Promise<void> {
    const refundNote = opts?.refundOwed
      ? ` The seller owes the buyer a refund of ${formatPayable(order)}.`
      : '';
    await this.orderNotify.dispatch({
      type: NotificationType.ORDER_CANCELLED,
      meta: { orderId: order.id, shopId: order.shopId },
      context: {
        shopId: order.shopId,
        buyerId: order.buyerId,
        skipUserId: opts?.skipUserId ?? null,
        title: 'Order cancelled',
        body: `Order ${order.code} was cancelled: ${reason}${refundNote ? `.${refundNote}` : ''}`,
      },
    });

    if (opts?.emailBuyer === false) return;
    try {
      const buyer = await this.usersService.findById(order.buyerId);
      if (!buyer?.email) return;
      await this.mailService.send({
        template: 'ORDER_CANCELLED',
        to: buyer.email,
        variables: {
          orderCode: order.code,
          message: `${reason}${refundNote ? `.${refundNote}` : ''}`,
        },
      });
    } catch (err) {
      this.audit.error({
        action: 'order.cancel_mail',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: order.id,
        reason: 'Failed to send order cancelled email',
        meta: { toBuyerId: order.buyerId },
        err,
      });
    }
  }
}
