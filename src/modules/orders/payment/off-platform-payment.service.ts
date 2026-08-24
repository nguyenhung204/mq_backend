import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import {
  ORDER_PAYMENT_MAX_SELLER_REJECTS,
} from '../../../common/constants/order.constants';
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
import {
  Order,
  PaymentProofHistoryEntry,
} from '../entities/order.entity';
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
    const previousUploadedAt = order.paymentProofUploadedAt;
    const previousRejectReason = order.paymentRejectedReason;
    const url = await this.proofImages.upload(orderId, file);
    const now = new Date();

    if (previousUrl && previousUrl !== url) {
      const history: PaymentProofHistoryEntry[] = [
        ...(order.paymentProofHistory ?? []),
        {
          url: previousUrl,
          uploadedAt: (previousUploadedAt ?? now).toISOString(),
          rejectedReason: previousRejectReason,
        },
      ];
      order.paymentProofHistory = history;
      await this.proofFiles.reclassifyPaymentToHistory(previousUrl);
    }

    order.paymentProofUrl = url;
    order.paymentProofUploadedAt = now;
    order.paymentProofPurgedAt = null;
    if (!order.paymentFirstProofAt) {
      order.paymentFirstProofAt = now;
    }
    order.paymentRejectedReason = null;
    const saved = await this.orderRepo.save(order);
    await this.proofFiles.record({
      kind: OrderProofKind.PAYMENT,
      orderId: saved.id,
      url,
      uploadedAt: now,
    });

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
    if (order.paymentEscalatedAt) {
      throw new ForbiddenActionException(
        'Payment review is escalated; only Admin/CS can reject this proof',
      );
    }
    return this.rejectProof(order, actor.id, reason, { countSellerReject: true });
  }

  async adminRejectPaid(actor: AuthUser, orderId: string, reason: string) {
    this.access.requireAllScope(actor.roles, Permission.FORCE_ORDER_PAYMENT);
    const order = await this.requirePendingOffPlatform(orderId);
    return this.rejectProof(order, actor.id, reason, { countSellerReject: false });
  }

  async buyerDisputePayment(buyerId: string, orderId: string, reason: string) {
    const order = await this.requirePendingOffPlatform(orderId);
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
    const alreadyDisputed = Boolean(order.paymentDisputeReason?.trim());
    order.paymentDisputeReason = trimmed;
    if (!order.paymentEscalatedAt) {
      order.paymentEscalatedAt = new Date();
    }
    const saved = await this.orderRepo.save(order);

    if (!alreadyDisputed) {
      await this.notifyPaymentStaff(
        saved,
        NotificationType.ORDER_PAYMENT_DISPUTED,
        'Buyer disputed rejected payment proof',
        `Buyer disputed rejected payment proof for order ${saved.code}. Reason: ${trimmed}`,
      );
      await this.orderNotify.toUser(
        saved.buyerId,
        'Payment dispute submitted',
        `Your complaint for order ${saved.code} was sent to Admin. They will review the bill.`,
        NotificationType.ORDER_PAYMENT_DISPUTED,
        this.paymentMeta(saved),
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

  /** Cron helper: escalate stale proof reviews and notify admin/CS. */
  async escalateStaleProof(order: Order): Promise<Order> {
    if (order.paymentEscalatedAt) return order;
    order.paymentEscalatedAt = new Date();
    const saved = await this.orderRepo.save(order);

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

    return saved;
  }

  private async rejectProof(
    order: Order,
    actorId: string,
    reason: string,
    opts: { countSellerReject: boolean },
  ) {
    if (!order.paymentProofUrl) {
      throw new OrderPaymentProofRequiredException(
        'No payment proof to reject',
      );
    }

    const trimmed = reason.trim();
    order.paymentRejectedReason = trimmed;
    if (opts.countSellerReject) {
      order.paymentRejectCount = (order.paymentRejectCount ?? 0) + 1;
    }

    let saved = await this.orderRepo.save(order);
    if (
      opts.countSellerReject &&
      saved.paymentRejectCount >= ORDER_PAYMENT_MAX_SELLER_REJECTS
    ) {
      saved = await this.escalateStaleProof(saved);
    }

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
  ): Promise<void> {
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
      title,
      body,
      type,
      this.paymentMeta(order),
    );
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
