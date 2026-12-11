import { UserRole } from '../../../common/constants/user-role';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import {
  ORDER_PAYMENT_MAX_SELLER_REJECTS,
} from '../../../common/constants/order.constants';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { Permission } from '../../../common/constants/permissions';
import {
  ForbiddenActionException,
  OrderNotFoundException,
  OrderPaymentMethodInvalidException,
  OrderPaymentNotPendingException,
  OrderPaymentProofRequiredException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { Order } from '../entities/order.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderItemRepository } from '../shared/order-item.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { toOrderView } from '../shared/order.mapper';
import { OrderRepository } from '../shared/order.repository';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { PaymentProofImageService } from './payment-proof-image.service';
import { OrderProofKind } from '../entities/order-proof-file.entity';
import { OrderProofFileRepository } from '../proof-retention/order-proof-file.repository';

const OFF_PLATFORM_METHODS = new Set<PaymentMethod>([
  PaymentMethod.OFF_PLATFORM,
  PaymentMethod.COD,
]);

@Injectable()
export class OffPlatformPaymentService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly proofImages: PaymentProofImageService,
    private readonly proofFiles: OrderProofFileRepository,
    private readonly access: OrderAccessService,
    private readonly orderNotify: OrderNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async uploadPaymentProof(
    buyerId: string,
    orderId: string,
    file: Express.Multer.File | undefined,
  ) {
    return this.storePaymentProof(buyerId, orderId, file, (order) => order.buyerId === buyerId, 'Buyer', { id: buyerId, roles: [] });
  }

  /** MQ-01: staff may attach a bill to an order they typed in (a bill is optional there). */
  async adminUploadPaymentProof(
    actor: AuthUser,
    orderId: string,
    file: Express.Multer.File | undefined,
  ) {
    this.access.requireAllScope(actor.roles, Permission.FORCE_ORDER_PAYMENT);
    return this.storePaymentProof(actor.id, orderId, file, (order) => Boolean(order.manualCompletedAt), 'Admin');
  }

  private async storePaymentProof(
    actorId: string,
    orderId: string,
    file: Express.Multer.File | undefined,
    allowed: (order: Order) => boolean,
    uploader: 'Buyer' | 'Admin',
    caller?: { id: string; roles: UserRole[] },
  ) {
    const order = await this.requirePendingOffPlatform(orderId, caller);
    if (!allowed(order)) {
      throw new ForbiddenActionException();
    }

    // Slow work (sharp + S3) BEFORE the row lock so the lock is held briefly.
    const url = await this.proofImages.upload(orderId, file);
    const now = new Date();

    let result: { saved: Order; previousUrl: string | null };
    try {
      // M10: re-read under lock; the entity read above is stale by now (the
      // 72h cron may have cancelled it, or staff confirmed/rejected).
      result = await this.withLockedPending(orderId, async (locked, manager) => {
        if (!allowed(locked)) {
          throw new ForbiddenActionException();
        }
        const previousUrl = locked.paymentProofUrl;
        if (previousUrl && previousUrl !== url) {
          locked.paymentProofHistory = [
            ...(locked.paymentProofHistory ?? []),
            {
              url: previousUrl,
              uploadedAt: (locked.paymentProofUploadedAt ?? now).toISOString(),
              rejectedReason: locked.paymentRejectedReason,
            },
          ];
        }
        locked.paymentProofUrl = url;
        locked.paymentProofUploadedAt = now;
        locked.paymentProofPurgedAt = null;
        if (!locked.paymentFirstProofAt) {
          locked.paymentFirstProofAt = now;
        }
        // a re-upload of a rejected bill (rejected by the seller or by staff) restarts the stale-bill clock
        if (locked.paymentRejectedReason) locked.paymentReuploadedAt = now;
        locked.paymentRejectedReason = null;
        const saved = await manager.save(Order, locked);
        return { saved, previousUrl };
      });
    } catch (err) {
      // The order moved on while we processed the image: do not orphan the file.
      await this.proofImages.tryDeleteByUrl(url);
      throw err;
    }
    const { saved, previousUrl } = result;
    if (previousUrl && previousUrl !== url) {
      await this.proofFiles.reclassifyPaymentToHistory(previousUrl);
    }
    await this.proofFiles.record({
      kind: OrderProofKind.PAYMENT,
      orderId: saved.id,
      url,
      uploadedAt: now,
    });

    this.audit.info({
      action: 'order.payment_proof.upload',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    await this.orderNotify.toShopOwner(
      saved.shopId,
      'Payment proof uploaded',
      `${uploader} uploaded payment proof for order ${saved.code}. Please review and confirm.`,
      NotificationType.ORDER_PAYMENT_PROOF_UPLOADED,
      { orderId: saved.id, shopId: saved.shopId },
    );

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment proof uploaded successfully',
      data: toOrderView(saved, items),
    };
  }

  async sellerConfirmPaid(actor: AuthUser, orderId: string) {
    const order = await this.requirePendingOffPlatform(orderId, actor);
    await this.access.assertResourceAccess({
      actorId: actor.id,
      actorRoles: actor.roles,
      permission: Permission.CONFIRM_ORDER_PAYMENT,
      shopId: order.shopId,
    });
    this.assertProofOrManual(order);

    const saved = await this.markPaid(order, actor.id, 'Seller confirmed off-platform payment');

    this.audit.info({
      action: 'order.payment.confirm',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    await this.orderNotify.dispatch({
      type: NotificationType.ORDER_PAYMENT_CONFIRMED,
      meta: { orderId: saved.id, shopId: saved.shopId },
      context: {
        shopId: saved.shopId,
        buyerId: saved.buyerId,
        skipUserId: actor.id,
        title: 'Payment confirmed',
        body: `Seller confirmed payment for order ${saved.code}. Your order will be prepared soon.`,
      },
    });

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment confirmed successfully',
      data: toOrderView(saved, items),
    };
  }

  async sellerRejectPaid(actor: AuthUser, orderId: string, reason: string) {
    const order = await this.requirePendingOffPlatform(orderId, actor);
    await this.access.assertResourceAccess({
      actorId: actor.id,
      actorRoles: actor.roles,
      permission: Permission.CONFIRM_ORDER_PAYMENT,
      shopId: order.shopId,
    });
    if (order.paymentEscalatedAt) {
      throw new ForbiddenActionException(
        'Payment review is escalated; only Admin/CS can reject this proof',
      );
    }
    return this.rejectProof(order.id, actor.id, reason, {
      countSellerReject: true,
    });
  }

  async adminRejectPaid(actor: AuthUser, orderId: string, reason: string) {
    this.access.requireAllScope(actor.roles, Permission.FORCE_ORDER_PAYMENT);
    const order = await this.requirePendingOffPlatform(orderId);
    return this.rejectProof(order.id, actor.id, reason, {
      countSellerReject: false,
    });
  }

  async buyerDisputePayment(buyerId: string, orderId: string, reason: string) {
    const order = await this.requirePendingOffPlatform(orderId, { id: buyerId, roles: [] });
    if (order.buyerId !== buyerId) {
      throw new ForbiddenActionException();
    }
    if (!order.paymentProofUrl) {
      throw new OrderPaymentProofRequiredException(
        'No payment proof to dispute',
      );
    }
    if (!order.paymentRejectedReason?.trim()) {
      throw new BadRequestException(
        'You can dispute only after the seller rejected the payment proof',
      );
    }

    const trimmed = reason.trim();
    const { saved, alreadyDisputed } = await this.withLockedPending(
      orderId,
      async (locked, manager) => {
        if (locked.buyerId !== buyerId) {
          throw new ForbiddenActionException();
        }
        if (!locked.paymentProofUrl) {
          throw new OrderPaymentProofRequiredException(
            'No payment proof to dispute',
          );
        }
        if (!locked.paymentRejectedReason?.trim()) {
          throw new BadRequestException(
            'You can dispute only after the seller rejected the payment proof',
          );
        }
        const already = Boolean(locked.paymentDisputeReason?.trim());
        locked.paymentDisputeReason = trimmed;
        if (!locked.paymentEscalatedAt) {
          locked.paymentEscalatedAt = new Date();
        }
        return {
          saved: await manager.save(Order, locked),
          alreadyDisputed: already,
        };
      },
    );

    if (!alreadyDisputed) {
      await this.notifyPaymentStaff(
        saved,
        NotificationType.ORDER_PAYMENT_DISPUTED,
        'Buyer disputed rejected payment proof',
        `Buyer disputed rejected payment proof for order ${saved.code}. Reason: ${trimmed}`,
        buyerId,
      );
    }

    this.audit.info({
      action: 'order.payment.dispute',
      outcome: 'success',
      actorId: buyerId,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId, reason: trimmed, alreadyDisputed },
    });

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: alreadyDisputed
        ? 'Payment dispute already submitted'
        : 'Payment dispute submitted successfully',
      data: toOrderView(saved, items),
    };
  }

  async adminForcePaid(actor: AuthUser, orderId: string, note?: string) {
    this.access.requireAllScope(actor.roles, Permission.FORCE_ORDER_PAYMENT);
    const order = await this.requirePendingOffPlatform(orderId);
    this.assertProofOrManual(order);

    const historyNote = note?.trim()
      ? `Admin force-paid: ${note.trim()}`
      : 'Admin force-paid off-platform payment';
    const saved = await this.markPaid(order, actor.id, historyNote);

    this.audit.info({
      action: 'order.payment.force_paid',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId, note: note?.trim() ?? null },
    });

    await this.orderNotify.dispatch({
      type: NotificationType.ORDER_PAYMENT_CONFIRMED,
      meta: { orderId: saved.id, shopId: saved.shopId },
      context: {
        shopId: saved.shopId,
        buyerId: saved.buyerId,
        skipUserId: actor.id,
        title: 'Payment confirmed',
        body: `Support marked order ${saved.code} as paid.`,
      },
    });

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment force-confirmed successfully',
      data: toOrderView(saved, items),
    };
  }

  /**
   * Cron helper: escalate stale proof reviews and notify admin/CS.
   * The passed entity may be stale; the row is re-read under lock.
   */
  async escalateStaleProof(order: Order): Promise<Order> {
    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(Order, {
        where: { id: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !locked ||
        locked.status !== OrderStatus.PENDING ||
        locked.paymentEscalatedAt ||
        locked.manualCompletedAt
      ) {
        return { order: locked ?? order, escalated: false };
      }
      locked.paymentEscalatedAt = new Date();
      return { order: await manager.save(Order, locked), escalated: true };
    });
    if (result.escalated) await this.afterEscalation(result.order);
    return result.order;
  }

  private async afterEscalation(saved: Order): Promise<void> {
    this.audit.info({
      action: 'order.payment.escalate',
      outcome: 'success',
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    await this.notifyPaymentStaff(
      saved,
      NotificationType.ORDER_PAYMENT_ESCALATED,
      'Payment review overdue',
      `Order ${saved.code} has payment proof awaiting seller review over 48h.`,
    );
  }

  private async rejectProof(
    orderId: string,
    actorId: string,
    reason: string,
    opts: { countSellerReject: boolean },
  ) {
    const trimmed = reason.trim();
    const { saved, escalated } = await this.withLockedPending(
      orderId,
      async (locked, manager) => {
        if (!locked.paymentProofUrl) {
          throw new OrderPaymentProofRequiredException(
            'No payment proof to reject',
          );
        }
        // Re-check under lock: escalation may have happened since the
        // controller-level check.
        if (opts.countSellerReject && locked.paymentEscalatedAt) {
          throw new ForbiddenActionException(
            'Payment review is escalated; only Admin/CS can reject this proof',
          );
        }
        locked.paymentRejectedReason = trimmed;
        if (opts.countSellerReject) {
          locked.paymentRejectCount = (locked.paymentRejectCount ?? 0) + 1;
        }
        let newlyEscalated = false;
        if (
          opts.countSellerReject &&
          locked.paymentRejectCount >= ORDER_PAYMENT_MAX_SELLER_REJECTS &&
          !locked.paymentEscalatedAt
        ) {
          locked.paymentEscalatedAt = new Date();
          newlyEscalated = true;
        }
        return {
          saved: await manager.save(Order, locked),
          escalated: newlyEscalated,
        };
      },
    );
    if (escalated) await this.afterEscalation(saved);

    this.audit.info({
      action: 'order.payment.reject',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: saved.id,
      meta: {
        shopId: saved.shopId,
        reason: trimmed,
        rejectCount: saved.paymentRejectCount,
      },
    });

    await this.orderNotify.toUser(
      saved.buyerId,
      'Payment proof rejected',
      `Seller rejected payment proof for order ${saved.code}. Reason: ${trimmed}`,
      NotificationType.ORDER_PAYMENT_REJECTED,
      this.paymentMeta(saved),
    );

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment proof rejected',
      data: toOrderView(saved, items),
    };
  }

  private paymentMeta(order: Order) {
    return {
      orderId: order.id,
      shopId: order.shopId,
      orderCode: order.code,
    };
  }

  private async notifyPaymentStaff(
    order: Order,
    type: NotificationType,
    title: string,
    body: string,
    skipUserId?: string | null,
  ): Promise<void> {
    await this.orderNotify.dispatch({
      type,
      meta: this.paymentMeta(order),
      context: {
        shopId: order.shopId,
        buyerId: order.buyerId,
        skipUserId,
        title,
        body,
      },
    });
  }

  /** A bill is required to confirm payment, except on a manual order (MQ-01). */
  private assertProofOrManual(order: Order): void {
    if (!order.paymentProofUrl && !order.manualCompletedAt) {
      throw new OrderPaymentProofRequiredException();
    }
  }

  private async markPaid(
    order: Order,
    actorId: string,
    historyNote: string,
  ): Promise<Order> {
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(Order, {
        where: { id: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new OrderNotFoundException();
      if (locked.status !== OrderStatus.PENDING) {
        throw new OrderPaymentNotPendingException();
      }
      this.assertProofOrManual(locked);

      const fromStatus = locked.status;
      locked.status = OrderStatus.PAID;
      locked.paidAt = new Date();
      locked.paymentRejectedReason = null;
      locked.paymentDisputeReason = null;
      const saved = await manager.save(Order, locked);

      await this.historyRepo.insert(
        {
          orderId: saved.id,
          fromStatus,
          toStatus: OrderStatus.PAID,
          actorId,
          note: historyNote,
        },
        manager,
      );

      return saved;
    });
  }

  /**
   * Reload the order with a row lock, re-check it is still an off-platform
   * PENDING order, run `mutate` and persist through the same manager. Never
   * save an entity read before the lock (a stale PENDING would overwrite a
   * newer CANCELLED / PAID).
   */
  private async withLockedPending<T>(
    orderId: string,
    mutate: (locked: Order, manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new OrderNotFoundException();
      if (!OFF_PLATFORM_METHODS.has(locked.paymentMethod)) {
        throw new OrderPaymentMethodInvalidException();
      }
      if (locked.status !== OrderStatus.PENDING) {
        throw new OrderPaymentNotPendingException();
      }
      return mutate(locked, manager);
    });
  }

  /** `caller`: set on buyer / seller routes so a stranger cannot tell a real order id from an unknown one. */
  private async requirePendingOffPlatform(
    orderId: string,
    caller?: { id: string; roles: UserRole[] },
  ): Promise<Order> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundException();
    if (caller) {
      await this.access.hideFromStrangers(caller.id, caller.roles, order, new OrderNotFoundException());
    }
    if (!OFF_PLATFORM_METHODS.has(order.paymentMethod)) {
      throw new OrderPaymentMethodInvalidException();
    }
    if (order.status !== OrderStatus.PENDING) {
      throw new OrderPaymentNotPendingException();
    }
    return order;
  }
}
