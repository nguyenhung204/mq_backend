import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { Permission } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotFoundException,
  OrderPaymentMethodInvalidException,
  OrderPaymentNotPendingException,
  OrderPaymentProofRequiredException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { UsersService } from '../../users/users.service';
import { Order } from '../entities/order.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderItemRepository } from '../shared/order-item.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { toOrderView } from '../shared/order.mapper';
import { OrderRepository } from '../shared/order.repository';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { PaymentProofImageService } from './payment-proof-image.service';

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
    private readonly access: OrderAccessService,
    private readonly orderNotify: OrderNotifyService,
    private readonly usersService: UsersService,
    private readonly audit: AuditLogger,
  ) {}

  async uploadPaymentProof(
    buyerId: string,
    orderId: string,
    file: Express.Multer.File | undefined,
  ) {
    const order = await this.requirePendingOffPlatform(orderId);
    if (order.buyerId !== buyerId) {
      throw new ForbiddenActionException();
    }

    const previousUrl = order.paymentProofUrl;
    const url = await this.proofImages.upload(orderId, file);

    order.paymentProofUrl = url;
    order.paymentProofUploadedAt = new Date();
    order.paymentRejectedReason = null;
    order.paymentEscalatedAt = null;
    const saved = await this.orderRepo.save(order);

    await this.proofImages.deleteByUrl(previousUrl);

    this.audit.info({
      action: 'order.payment_proof.upload',
      outcome: 'success',
      actorId: buyerId,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    await this.orderNotify.toShopOwner(
      saved.shopId,
      'Payment proof uploaded',
      `Buyer uploaded payment proof for order ${saved.code}. Please review and confirm.`,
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
    const order = await this.requirePendingOffPlatform(orderId);
    await this.access.assertResourceAccess({
      actorId: actor.id,
      actorRoles: actor.roles,
      permission: Permission.CONFIRM_ORDER_PAYMENT,
      shopId: order.shopId,
    });
    if (!order.paymentProofUrl) {
      throw new OrderPaymentProofRequiredException();
    }

    const saved = await this.markPaid(order, actor.id, 'Seller confirmed off-platform payment');

    this.audit.info({
      action: 'order.payment.confirm',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    await this.orderNotify.toUser(
      saved.buyerId,
      'Payment confirmed',
      `Seller confirmed payment for order ${saved.code}. Your order will be prepared soon.`,
      NotificationType.ORDER_PAYMENT_CONFIRMED,
      { orderId: saved.id, shopId: saved.shopId },
    );

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment confirmed successfully',
      data: toOrderView(saved, items),
    };
  }

  async sellerRejectPaid(actor: AuthUser, orderId: string, reason: string) {
    const order = await this.requirePendingOffPlatform(orderId);
    await this.access.assertResourceAccess({
      actorId: actor.id,
      actorRoles: actor.roles,
      permission: Permission.CONFIRM_ORDER_PAYMENT,
      shopId: order.shopId,
    });
    if (!order.paymentProofUrl) {
      throw new OrderPaymentProofRequiredException(
        'No payment proof to reject',
      );
    }

    const trimmed = reason.trim();
    order.paymentRejectedReason = trimmed;
    // Keep proof so buyer can see what was rejected; re-upload clears reason.
    const saved = await this.orderRepo.save(order);

    this.audit.info({
      action: 'order.payment.reject',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId, reason: trimmed },
    });

    await this.orderNotify.toUser(
      saved.buyerId,
      'Payment proof rejected',
      `Seller rejected payment proof for order ${saved.code}. Reason: ${trimmed}`,
      NotificationType.ORDER_PAYMENT_REJECTED,
      { orderId: saved.id, shopId: saved.shopId },
    );

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment proof rejected',
      data: toOrderView(saved, items),
    };
  }

  async adminForcePaid(actor: AuthUser, orderId: string, note?: string) {
    this.access.requireAllScope(actor.roles, Permission.FORCE_ORDER_PAYMENT);
    const order = await this.requirePendingOffPlatform(orderId);
    if (!order.paymentProofUrl) {
      throw new OrderPaymentProofRequiredException();
    }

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

    await this.orderNotify.toUser(
      saved.buyerId,
      'Payment confirmed',
      `Support marked order ${saved.code} as paid.`,
      NotificationType.ORDER_PAYMENT_CONFIRMED,
      { orderId: saved.id, shopId: saved.shopId },
    );
    await this.orderNotify.toShopOwner(
      saved.shopId,
      'Payment force-confirmed',
      `Support marked order ${saved.code} as paid.`,
      NotificationType.ORDER_PAYMENT_CONFIRMED,
      { orderId: saved.id, shopId: saved.shopId },
    );

    const items = await this.itemRepo.findByOrderId(saved.id);
    return {
      message: 'Payment force-confirmed successfully',
      data: toOrderView(saved, items),
    };
  }

  async adminRejectPaid(actor: AuthUser, orderId: string, reason: string) {
    this.access.requireAllScope(actor.roles, Permission.FORCE_ORDER_PAYMENT);
    return this.sellerRejectPaid(actor, orderId, reason);
  }

  /** Cron helper: escalate stale proof reviews and notify admin/CS. */
  async escalateStaleProof(order: Order): Promise<Order> {
    order.paymentEscalatedAt = new Date();
    const saved = await this.orderRepo.save(order);

    this.audit.info({
      action: 'order.payment.escalate',
      outcome: 'success',
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    const [admins, superAdmins, csUsers] = await Promise.all([
      this.usersService.findActiveByRole(UserRole.ADMIN),
      this.usersService.findActiveByRole(UserRole.SUPER_ADMIN),
      this.usersService.findActiveByRole(UserRole.CS),
    ]);
    const recipients = new Map(
      [...admins, ...superAdmins, ...csUsers].map((u) => [u.id, u]),
    );
    await this.orderNotify.toUsers(
      [...recipients.keys()],
      'Payment review overdue',
      `Order ${saved.code} has payment proof awaiting seller review over 48h.`,
      NotificationType.ORDER_PAYMENT_ESCALATED,
      { orderId: saved.id, shopId: saved.shopId },
    );

    return saved;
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
      if (!locked.paymentProofUrl) {
        throw new OrderPaymentProofRequiredException();
      }

      const fromStatus = locked.status;
      locked.status = OrderStatus.PAID;
      locked.paidAt = new Date();
      locked.paymentRejectedReason = null;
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

  private async requirePendingOffPlatform(orderId: string): Promise<Order> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundException();
    if (!OFF_PLATFORM_METHODS.has(order.paymentMethod)) {
      throw new OrderPaymentMethodInvalidException();
    }
    if (order.status !== OrderStatus.PENDING) {
      throw new OrderPaymentNotPendingException();
    }
    return order;
  }
}
