import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import {
  RMA_EVIDENCE_MAX_COUNT,
  RMA_WINDOW_DAYS,
} from '../../../common/constants/order.constants';
import {
  ORDER_REFUNDED_EVENT,
  OrderRefundedPayload,
} from '../../../common/constants/order-events';
import { OrderStatus } from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import { Permission } from '../../../common/constants/permissions';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  InvalidRmaEvidenceException,
  OrderInvalidTransitionException,
  OrderNotFoundException,
  RmaAlreadyExistsException,
  RmaNotAllowedException,
  RmaNotFoundException,
  RmaNotPendingException,
  RmaWindowExpiredException,
} from '../../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { UsersService } from '../../users/users.service';
import { Order } from '../entities/order.entity';
import { RmaBankInfo, RmaRequest } from '../entities/rma-request.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { OrderRepository } from '../shared/order.repository';
import { RmaEvidenceImageService } from './rma-evidence-image.service';
import { toRmaView } from './rma.mapper';
import { RmaRepository } from './rma.repository';
import { ShopsRepository } from '../../shops/shops.repository';

const REFUNDABLE_RMA_STATUSES: RmaStatus[] = [
  RmaStatus.APPROVED,
  RmaStatus.RETURN_SHIPPED,
  RmaStatus.RETURN_RECEIVED,
  RmaStatus.REFUND_PENDING,
  RmaStatus.REFUND_SENT,
];

@Injectable()
export class RmaService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly rmaRepo: RmaRepository,
    private readonly orderRepo: OrderRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly evidenceImages: RmaEvidenceImageService,
    private readonly usersService: UsersService,
    private readonly orderNotify: OrderNotifyService,
    private readonly access: OrderAccessService,
    private readonly audit: AuditLogger,
    private readonly shopsRepository: ShopsRepository,
    private readonly events: EventEmitter2,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    input: { reason: string; bankInfo: RmaBankInfo },
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);

    const rma = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();
      if (order.buyerId !== actorId) {
        throw new ForbiddenActionException();
      }

      this.assertRmaWindow(order);

      const existing = await this.rmaRepo.findActiveByOrderId(
        order.id,
        manager,
      );
      if (existing) throw new RmaAlreadyExistsException();

      return this.rmaRepo.insert(
        {
          orderId: order.id,
          buyerId: order.buyerId,
          shopId: order.shopId,
          reason: input.reason,
          bankInfo: input.bankInfo,
        },
        manager,
      );
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.notifySellerAndCs(order, rma);
    }

    this.audit.info({
      action: 'rma.create',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { orderId: rma.orderId, shopId: rma.shopId },
    });

    return {
      message: 'RMA request created successfully',
      data: toRmaView(rma),
    };
  }

  async uploadEvidence(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    files: Express.Multer.File[] | undefined,
  ) {
    const rma = await this.assertBuyerPendingRma(actorId, actorRoles, rmaId);
    const remaining = RMA_EVIDENCE_MAX_COUNT - (rma.evidenceUrls?.length ?? 0);
    if (remaining <= 0) {
      throw new InvalidRmaEvidenceException(
        `You already have ${RMA_EVIDENCE_MAX_COUNT} evidence images`,
      );
    }

    const urls = await this.evidenceImages.uploadMany(rma.id, files, remaining);
    rma.evidenceUrls = [...(rma.evidenceUrls ?? []), ...urls];
    const saved = await this.rmaRepo.save(rma);

    this.audit.info({
      action: 'rma.evidence.upload',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: saved.id,
      meta: { added: urls.length, total: saved.evidenceUrls.length },
    });

    return {
      message: 'RMA evidence uploaded successfully',
      data: toRmaView(saved),
    };
  }

  async removeEvidence(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    urls: string[],
  ) {
    const rma = await this.assertBuyerPendingRma(actorId, actorRoles, rmaId);
    const current = new Set(rma.evidenceUrls ?? []);
    const toRemove = urls.filter((u) => current.has(u));
    if (toRemove.length === 0) {
      return {
        message: 'RMA evidence updated successfully',
        data: toRmaView(rma),
      };
    }

    rma.evidenceUrls = (rma.evidenceUrls ?? []).filter(
      (u) => !toRemove.includes(u),
    );
    const saved = await this.rmaRepo.save(rma);
    await this.evidenceImages.deleteUrls(toRemove);

    this.audit.info({
      action: 'rma.evidence.remove',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: saved.id,
      meta: { removed: toRemove.length },
    });

    return {
      message: 'RMA evidence updated successfully',
      data: toRmaView(saved),
    };
  }

  async listAdmin(
    actorRoles: UserRole[],
    input: PaginationInput & { status?: RmaStatus },
  ) {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);

    const result = await this.rmaRepo.list({
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    // Batch-fetch orders, buyers, shops to avoid N+1
    const orderIds = [...new Set(result.items.map((r) => r.orderId))];
    const buyerIds = [...new Set(result.items.map((r) => r.buyerId))];
    const shopIds = [...new Set(result.items.map((r) => r.shopId))];

    const [orders, buyers, shops] = await Promise.all([
      this.orderRepo.findByIds(orderIds),
      this.usersService.findByIds(buyerIds),
      this.shopsRepository.findByIds(shopIds),
    ]);

    const orderById = new Map(orders.map((o) => [o.id, o]));
    const buyerById = new Map(buyers.map((u) => [u.id, u]));
    const shopById = new Map(shops.map((s) => [s.id, s]));

    return {
      message: 'RMA requests retrieved successfully',
      data: toPaginatedData(
        result.items.map((r) =>
          toRmaView(r, {
            orderName: orderById.get(r.orderId)?.code ?? null,
            buyerName: buyerById.get(r.buyerId)?.fullName ?? null,
            shopName: shopById.get(r.shopId)?.name ?? null,
          }),
        ),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getAdminById(actorRoles: UserRole[], rmaId: string) {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);

    const rma = await this.rmaRepo.findById(rmaId);
    if (!rma) throw new RmaNotFoundException();

    const [order, buyers, shops] = await Promise.all([
      this.orderRepo.findById(rma.orderId),
      this.usersService.findByIds([rma.buyerId]),
      this.shopsRepository.findByIds([rma.shopId]),
    ]);

    return {
      message: 'RMA request retrieved successfully',
      data: {
        ...toRmaView(rma, {
          orderName: order?.code ?? null,
          buyerName: buyers[0]?.fullName ?? null,
          shopName: shops[0]?.name ?? null,
        }),
        orderStatus: order?.status ?? null,
      },
    };
  }

  async approve(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);

    const existing = await this.rmaRepo.findById(rmaId);
    if (!existing) throw new RmaNotFoundException();
    if (existing.status !== RmaStatus.PENDING) {
      throw new RmaNotPendingException();
    }

    const { rma, order } = await this.dataSource.transaction(async (manager) => {
      const rma = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rma) throw new RmaNotFoundException();
      if (rma.status !== RmaStatus.PENDING) {
        throw new RmaNotPendingException();
      }

      const order = await manager.findOne(Order, {
        where: { id: rma.orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();
      if (order.status !== OrderStatus.DELIVERED) {
        throw new RmaNotAllowedException();
      }

      const fromStatus = order.status;
      order.status = OrderStatus.REFUND_APPROVED;
      await this.orderRepo.save(order, manager);

      await this.historyRepo.insert(
        {
          orderId: order.id,
          fromStatus,
          toStatus: OrderStatus.REFUND_APPROVED,
          actorId,
          note: note ?? 'RMA approved',
        },
        manager,
      );

      rma.status = RmaStatus.APPROVED;
      rma.reviewerId = actorId;
      rma.reviewNote = note ?? null;
      rma.decidedAt = new Date();
      const savedRma = await this.rmaRepo.save(rma, manager);
      return { rma: savedRma, order };
    });

    await this.notifyBuyerDecision(rma, order, true);
    await this.notifyAccountants(order, rma);

    this.audit.info({
      action: 'rma.approve',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { orderId: order.id },
    });

    return {
      message: 'RMA approved successfully',
      data: toRmaView(rma),
    };
  }

  async reject(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note: string,
  ) {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);

    const existing = await this.rmaRepo.findById(rmaId);
    if (!existing) throw new RmaNotFoundException();
    if (existing.status !== RmaStatus.PENDING) {
      throw new RmaNotPendingException();
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.PENDING) {
        throw new RmaNotPendingException();
      }

      locked.status = RmaStatus.REJECTED;
      locked.reviewerId = actorId;
      locked.reviewNote = note;
      locked.decidedAt = new Date();
      return this.rmaRepo.save(locked, manager);
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.notifyBuyerDecision(rma, order, false);
    }

    this.audit.info({
      action: 'rma.reject',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { orderId: rma.orderId },
    });

    return {
      message: 'RMA rejected successfully',
      data: toRmaView(rma),
    };
  }

  async markReturnShipped(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    const rma = await this.transitionRmaStatus({
      actorId,
      actorRoles,
      rmaId,
      from: [RmaStatus.APPROVED],
      to: RmaStatus.RETURN_SHIPPED,
      action: 'rma.return_shipped',
      note,
    });

    return {
      message: 'RMA return shipment marked successfully',
      data: toRmaView(rma),
    };
  }

  async markReturnReceived(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    const rma = await this.transitionRmaStatus({
      actorId,
      actorRoles,
      rmaId,
      from: [RmaStatus.RETURN_SHIPPED],
      to: RmaStatus.REFUND_PENDING,
      action: 'rma.return_received',
      note,
      requireShopOrReview: true,
    });

    return {
      message: 'RMA return received; refund is pending',
      data: toRmaView(rma),
    };
  }

  async markRefundSent(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    const rma = await this.transitionRmaStatus({
      actorId,
      actorRoles,
      rmaId,
      from: [RmaStatus.REFUND_PENDING, RmaStatus.RETURN_RECEIVED],
      to: RmaStatus.REFUND_SENT,
      action: 'rma.refund_sent',
      note,
      requireShopOrReview: true,
    });

    return {
      message: 'RMA refund marked sent',
      data: toRmaView(rma),
    };
  }

  async confirmCompleted(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    const rma = await this.transitionRmaStatus({
      actorId,
      actorRoles,
      rmaId,
      from: [RmaStatus.REFUND_SENT],
      to: RmaStatus.CLOSED,
      action: 'rma.completed',
      note,
      requireBuyer: true,
    });

    return {
      message: 'RMA completed successfully',
      data: toRmaView(rma),
    };
  }

  /**
   * Accountant confirms external refund done:
   * order REFUND_APPROVED → REFUNDED; RMA refund state → CLOSED.
   */
  async markRefunded(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);

    const existing = await this.rmaRepo.findById(rmaId);
    if (!existing) throw new RmaNotFoundException();
    if (!REFUNDABLE_RMA_STATUSES.includes(existing.status)) {
      throw new RmaNotPendingException(
        'Only approved or in-progress refund RMA can be marked refunded',
      );
    }

    const { rma, order } = await this.dataSource.transaction(async (manager) => {
      const rma = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rma) throw new RmaNotFoundException();
      if (!REFUNDABLE_RMA_STATUSES.includes(rma.status)) {
        throw new RmaNotPendingException(
          'Only approved or in-progress refund RMA can be marked refunded',
        );
      }

      const order = await manager.findOne(Order, {
        where: { id: rma.orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();
      if (order.status !== OrderStatus.REFUND_APPROVED) {
        throw new OrderInvalidTransitionException(
          'Order must be REFUND_APPROVED before marking REFUNDED',
        );
      }

      const fromStatus = order.status;
      order.status = OrderStatus.REFUNDED;
      await this.orderRepo.save(order, manager);

      await this.historyRepo.insert(
        {
          orderId: order.id,
          fromStatus,
          toStatus: OrderStatus.REFUNDED,
          actorId,
          note: note ?? 'External refund completed',
        },
        manager,
      );

      rma.status = RmaStatus.CLOSED;
      rma.reviewNote = note ?? rma.reviewNote;
      const savedRma = await this.rmaRepo.save(rma, manager);
      return { rma: savedRma, order };
    });

    await this.orderNotify.toUser(
      order.buyerId,
      'Refund completed',
      `Order ${order.code} has been marked refunded. Please check your bank account.`,
      NotificationType.RMA_REFUND_COMPLETED,
      { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
    );

    this.audit.info({
      action: 'rma.mark_refunded',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { orderId: order.id, orderStatus: order.status },
    });

    this.events.emit(ORDER_REFUNDED_EVENT, {
      orderId: order.id,
      buyerId: order.buyerId,
      shopId: order.shopId,
    } satisfies OrderRefundedPayload);

    return {
      message: 'Order marked as refunded successfully',
      data: {
        ...toRmaView(rma),
        orderCode: order.code,
        orderStatus: order.status,
      },
    };
  }

  private async transitionRmaStatus(input: {
    actorId: string;
    actorRoles: UserRole[];
    rmaId: string;
    from: RmaStatus[];
    to: RmaStatus;
    action: string;
    note?: string;
    requireBuyer?: boolean;
    requireShopOrReview?: boolean;
  }): Promise<RmaRequest> {
    this.access.requirePermission(input.actorRoles, Permission.PROCESS_RMA);

    const existing = await this.rmaRepo.findById(input.rmaId);
    if (!existing) throw new RmaNotFoundException();

    if (input.requireBuyer && existing.buyerId !== input.actorId) {
      throw new ForbiddenActionException();
    }

    await this.access.assertResourceAccess({
      actorId: input.actorId,
      actorRoles: input.actorRoles,
      permission: Permission.PROCESS_RMA,
      buyerId: input.requireShopOrReview ? undefined : existing.buyerId,
      shopId: existing.shopId,
      allowApprove: true,
    });

    if (!input.from.includes(existing.status)) {
      throw new RmaNotPendingException(
        `RMA must be ${input.from.join(' or ')} before ${input.to}`,
      );
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: input.rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (!input.from.includes(locked.status)) {
        throw new RmaNotPendingException(
          `RMA must be ${input.from.join(' or ')} before ${input.to}`,
        );
      }
      locked.status = input.to;
      if (input.note?.trim()) {
        locked.reviewNote = input.note.trim();
      }
      return this.rmaRepo.save(locked, manager);
    });

    this.audit.info({
      action: input.action,
      outcome: 'success',
      actorId: input.actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { orderId: rma.orderId, status: rma.status },
    });

    return rma;
  }

  private assertRmaWindow(order: Order): void {
    if (order.status !== OrderStatus.DELIVERED || !order.deliveredAt) {
      throw new RmaNotAllowedException();
    }
    const deadline = new Date(order.deliveredAt);
    deadline.setUTCDate(deadline.getUTCDate() + RMA_WINDOW_DAYS);
    if (Date.now() > deadline.getTime()) {
      throw new RmaWindowExpiredException();
    }
  }

  private async assertBuyerPendingRma(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
  ): Promise<RmaRequest> {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const rma = await this.rmaRepo.findById(rmaId);
    if (!rma) throw new RmaNotFoundException();
    if (rma.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    if (rma.status !== RmaStatus.PENDING) {
      throw new RmaNotPendingException();
    }
    return rma;
  }

  private async notifySellerAndCs(
    order: Order,
    rma: RmaRequest,
  ): Promise<void> {
    const title = 'New RMA request';
    const body = `Buyer opened RMA for order ${order.code}`;

    await this.orderNotify.toShopOwner(
      order.shopId,
      title,
      body,
      NotificationType.RMA_NEW,
      { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
    );

    const recipientIds = new Set<string>();
    try {
      const csStaff = await this.usersService.findActiveByShopAndRole(
        order.shopId,
        UserRole.CS,
      );
      for (const u of csStaff) recipientIds.add(u.id);
    } catch {
      // non-blocking
    }
    await this.orderNotify.toUsers(
      [...recipientIds],
      title,
      body,
      NotificationType.RMA_NEW,
      { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
    );

    this.audit.info({
      action: 'rma.notify_create',
      outcome: 'success',
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { csRecipients: recipientIds.size },
    });
  }

  private async notifyBuyerDecision(
    rma: RmaRequest,
    order: Order,
    approved: boolean,
  ): Promise<void> {
    await this.orderNotify.toUser(
      rma.buyerId,
      approved ? 'RMA approved' : 'RMA rejected',
      approved
        ? `RMA for order ${order.code} was approved. Refund will be processed externally.`
        : `RMA for order ${order.code} was rejected${rma.reviewNote ? `: ${rma.reviewNote}` : ''}`,
      approved ? NotificationType.RMA_APPROVED : NotificationType.RMA_REJECTED,
      { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
    );
  }

  private async notifyAccountants(
    order: Order,
    rma: RmaRequest,
  ): Promise<void> {
    try {
      const accountants = await this.usersService.findActiveByRole(
        UserRole.ACCOUNTANT,
      );
      await this.orderNotify.toUsers(
        accountants.map((u) => u.id),
        'RMA approved — external refund',
        `Order ${order.code}: refund via bank ${rma.bankInfo.bankName} / ${rma.bankInfo.accountNumber}`,
        NotificationType.RMA_APPROVED_EXTERNAL_REFUND,
        { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
      );
    } catch {
      // non-blocking
    }
  }
}
