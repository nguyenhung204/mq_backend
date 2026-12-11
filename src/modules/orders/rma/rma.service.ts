import { maskAccountNumber } from '../../../common/crypto/bank-info-cipher';
import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource, EntityManager } from 'typeorm';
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
import {
  isRmaOpenRequest,
  RmaStatus,
} from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  InvalidRmaEvidenceException,
  OrderInvalidTransitionException,
  OrderNotFoundException,
  RmaAlreadyExistsException,
  RmaNotAllowedException,
  RmaNotFoundException,
  RmaEscalationRequiredException,
  RmaNotPendingException,
  RmaPartialRefundNotAllowedException,
  RmaRefundAmountInvalidException,
  RmaWindowExpiredException,
} from '../../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { UsersService } from '../../users/users.service';
import { ShopsRepository } from '../../shops/shops.repository';
import { OrderListView } from '../dto/list-orders-query.dto';
import { Order } from '../entities/order.entity';
import { RmaBankInfo, RmaRequest } from '../entities/rma-request.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderSalesEligibilityService } from '../shared/order-sales-eligibility.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { OrderRepository } from '../shared/order.repository';
import { formatRefundAmount, formatRefundAmountWithTwd } from '../shared/payable-amount';
import { RmaEvidenceImageService } from './rma-evidence-image.service';
import { centsToMoney, decideRefundCents, isFullRefund, moneyToCents } from './refund-amount';
import { toRmaView } from './rma.mapper';
import { RmaRepository } from './rma.repository';
import { OrderProofKind } from '../entities/order-proof-file.entity';
import { OrderProofFileRepository } from '../proof-retention/order-proof-file.repository';
import { selfDealing } from '../refund-cases/refund-case.errors';
import { RefundCaseChange, RefundCaseRecorder } from '../refund-cases/refund-case.recorder';

const FORCE_COMPLETE_FROM: RmaStatus[] = [
  RmaStatus.REFUND_SENT,
  RmaStatus.REFUND_PENDING,
  RmaStatus.DISPUTED,
];

@Injectable()
export class RmaService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly rmaRepo: RmaRepository,
    private readonly orderRepo: OrderRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly evidenceImages: RmaEvidenceImageService,
    private readonly proofFiles: OrderProofFileRepository,
    private readonly usersService: UsersService,
    private readonly orderNotify: OrderNotifyService,
    private readonly access: OrderAccessService,
    private readonly audit: AuditLogger,
    private readonly shopsRepository: ShopsRepository,
    private readonly events: EventEmitter2,
    private readonly salesEligibility: OrderSalesEligibilityService,
    private readonly refundCases: RefundCaseRecorder,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    input: { reason: string; bankInfo: RmaBankInfo },
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);

    // before the transaction: this check needs its own DB connection, and taking one while the order row is locked
    // let parallel callers (each holding a connection, waiting for the lock) exhaust the pool
    const found = await this.orderRepo.findById(orderId);
    if (!found) throw new OrderNotFoundException();
    await this.access.hideFromStrangers(actorId, actorRoles, found, new OrderNotFoundException());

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
      await this.notifySellerAndCs(order, rma, actorId);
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
    const rma = await this.assertBuyerOpenRequestRma(actorId, actorRoles, rmaId);
    const remaining = RMA_EVIDENCE_MAX_COUNT - (rma.evidenceUrls?.length ?? 0);
    if (remaining <= 0) {
      throw new InvalidRmaEvidenceException(
        `You already have ${RMA_EVIDENCE_MAX_COUNT} evidence images`,
      );
    }

    const urls = await this.evidenceImages.uploadMany(rma.id, files, remaining);
    // append to the FRESH list under lock (two uploads at once keep both), only the evidence column, only while open
    const saved = await this.rmaRepo.mutateProofFields(
      rma.id,
      (fresh) => ({ evidenceUrls: [...(fresh.evidenceUrls ?? []), ...urls] }),
      [RmaStatus.PENDING, RmaStatus.REQUESTED],
    );
    if (!saved) {
      await this.evidenceImages.tryDeleteUrls(urls);
      throw new RmaNotPendingException();
    }
    const uploadedAt = new Date();
    await this.proofFiles.recordMany(
      urls.map((url) => ({
        kind: OrderProofKind.RMA_EVIDENCE,
        orderId: saved.orderId,
        rmaId: saved.id,
        url,
        uploadedAt,
      })),
    );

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
    const rma = await this.assertBuyerOpenRequestRma(actorId, actorRoles, rmaId);
    const current = new Set(rma.evidenceUrls ?? []);
    const toRemove = urls.filter((u) => current.has(u));
    if (toRemove.length === 0) {
      return {
        message: 'RMA evidence updated successfully',
        data: toRmaView(rma),
      };
    }

    const saved = await this.rmaRepo.mutateProofFields(
      rma.id,
      (fresh) => ({
        evidenceUrls: (fresh.evidenceUrls ?? []).filter((u) => !toRemove.includes(u)),
      }),
      [RmaStatus.PENDING, RmaStatus.REQUESTED],
    );
    if (!saved) throw new RmaNotPendingException();
    await this.proofFiles.deleteByUrls(toRemove);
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

  /** Seller uploads bank-transfer proof while REFUND_PENDING (required before refund-sent). */
  async uploadRefundProof(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    file: Express.Multer.File | undefined,
  ) {
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (existing.status !== RmaStatus.REFUND_PENDING) {
      throw new RmaNotPendingException(
        'Refund proof can only be uploaded while REFUND_PENDING',
      );
    }

    const previousUrl = existing.refundProofUrl;
    const url = await this.evidenceImages.uploadRefundProof(rmaId, file);
    const uploadedAt = new Date();
    existing.refundProofUrl = url;
    existing.refundProofUploadedAt = uploadedAt;
    existing.refundProofPurgedAt = null;
    const changed = await this.rmaRepo.patchIf(
      existing.id,
      [RmaStatus.REFUND_PENDING],
      {
        refundProofUrl: url,
        refundProofUploadedAt: uploadedAt,
        refundProofPurgedAt: null,
      },
    );
    if (!changed) {
      await this.evidenceImages.tryDeleteUrls([url]);
      throw new RmaNotPendingException(
        'Refund proof can only be uploaded while REFUND_PENDING',
      );
    }
    const saved = existing;
    if (previousUrl && previousUrl !== url) {
      await this.proofFiles.deleteByUrls([previousUrl]);
      await this.evidenceImages.deleteUrls([previousUrl]);
    }
    await this.proofFiles.record({
      kind: OrderProofKind.RMA_REFUND,
      orderId: saved.orderId,
      rmaId: saved.id,
      url,
      uploadedAt,
    });

    this.audit.info({
      action: 'rma.refund_proof.upload',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: saved.id,
    });

    return {
      message: 'Refund transfer proof uploaded successfully',
      data: toRmaView(saved),
    };
  }

  async listAdmin(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & { status?: RmaStatus; escalated?: boolean },
  ) {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);
    // N1: staff bound to a shop review that shop's RMAs only
    const boundShopId = await this.access.resolveStaffListShopId(actorId, actorRoles);
    return this.listEnriched({
      shopId: boundShopId ?? undefined,
      status: input.status,
      escalated: input.escalated,
      page: input.page,
      pageSize: input.pageSize,
    });
  }

  async listForShop(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & { status?: RmaStatus; escalated?: boolean },
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const filter = await this.access.resolveListFilter(
      actorId,
      actorRoles,
      Permission.PROCESS_RMA,
      OrderListView.SHOP,
    );
    return this.listEnriched({
      status: input.status,
      escalated: input.escalated,
      shopId: filter.shopId,
      page: input.page,
      pageSize: input.pageSize,
    });
  }

  async listForBuyer(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & { status?: RmaStatus },
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    return this.listEnriched({
      status: input.status,
      buyerId: actorId,
      page: input.page,
      pageSize: input.pageSize,
    });
  }

  async getAdminById(actorId: string, actorRoles: UserRole[], rmaId: string) {
    await this.requireRmaForReview(actorId, actorRoles, rmaId);
    return this.getEnriched(rmaId);
  }

  async getByIdForActor(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
  ) {
    const rma = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.access.assertResourceAccess({
      actorId,
      actorRoles,
      permission: Permission.PROCESS_RMA,
      shopId: rma.shopId,
      buyerId: rma.buyerId,
      allowApprove: true,
    });
    return this.getEnriched(rmaId);
  }

  async approve(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
    refundAmount?: string,
  ) {
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (!isRmaOpenRequest(existing.status)) {
      throw new RmaNotPendingException();
    }
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    const { rma, order } = await this.dataSource.transaction(async (manager) => {
      const rma = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rma) throw new RmaNotFoundException();
      if (!isRmaOpenRequest(rma.status)) {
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

      // MQ-02: only a whole order is refunded. A caller may still send the amount, but only the order total.
      if (refundAmount !== undefined && moneyToCents(refundAmount) !== moneyToCents(order.total)) {
        throw new RmaPartialRefundNotAllowedException({ orderTotal: order.total, requested: refundAmount });
      }
      // What is left is refunded. It is below the total only for an order with a partial refund from before MQ-02.
      const priorCents = await this.rmaRepo.sumCompletedRefundCents(
        order.id,
        rma.id,
        manager,
      );
      const decision = decideRefundCents(order.total, priorCents);
      if (!decision) {
        throw new RmaRefundAmountInvalidException('Nothing is left to refund on this order', {
          orderTotal: order.total,
          alreadyRefunded: centsToMoney(priorCents),
          requested: refundAmount ?? null,
        });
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

      this.applyStatus(rma, RmaStatus.APPROVED);
      // S3/R3: record what is owed (default the whole remaining total); no wallet movement.
      rma.refundAmount = priorCents === 0 ? order.total : centsToMoney(decision.refundCents);
      rma.refundCurrency = order.currency;
      rma.reviewerId = actorId;
      rma.reviewNote = note ?? null;
      rma.decidedAt = new Date();
      const savedRma = await this.rmaRepo.save(rma, manager);
      return { rma: savedRma, order };
    });

    await this.notifyBuyerDecision(rma, order, true);
    await this.notifyAccountants(order, rma, actorId);

    this.audit.info({
      action: 'rma.approve',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: {
        orderId: order.id,
        refundAmount: rma.refundAmount,
        refundCurrency: rma.refundCurrency,
      },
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
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (!isRmaOpenRequest(existing.status)) {
      throw new RmaNotPendingException();
    }
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (!isRmaOpenRequest(locked.status)) {
        throw new RmaNotPendingException();
      }

      this.applyStatus(locked, RmaStatus.REJECTED);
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
    input: { trackingCode: string; carrier?: string; note?: string },
  ) {
    const tracking = input.trackingCode?.trim();
    if (!tracking || tracking.length < 3) {
      throw new RmaNotPendingException('Return tracking code is required');
    }

    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (existing.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    if (existing.status !== RmaStatus.APPROVED) {
      throw new RmaNotPendingException('RMA must be APPROVED before shipping');
    }

    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.APPROVED) {
        throw new RmaNotPendingException('RMA must be APPROVED before shipping');
      }
      this.applyStatus(locked, RmaStatus.RETURN_SHIPPED);
      locked.returnTrackingCode = tracking;
      locked.returnCarrier = input.carrier?.trim() || null;
      locked.returnShippedAt = new Date();
      if (input.note?.trim()) locked.reviewNote = input.note.trim();
      return this.rmaRepo.save(locked, manager);
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.orderNotify.toShopOwner(
        order.shopId,
        'Return shipped',
        `Buyer shipped return for order ${order.code}. Tracking: ${tracking}`,
        NotificationType.RMA_RETURN_SHIPPED,
        { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
        { skipUserId: actorId },
      );
    }

    this.audit.info({
      action: 'rma.return_shipped',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { tracking },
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
    opts?: { force?: boolean },
  ) {
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (opts?.force) this.assertEscalatedOrReview(existing, actorRoles);

    if (existing.status !== RmaStatus.RETURN_SHIPPED) {
      throw new RmaNotPendingException(
        'RMA must be RETURN_SHIPPED before receive',
      );
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.RETURN_SHIPPED) {
        throw new RmaNotPendingException(
          'RMA must be RETURN_SHIPPED before receive',
        );
      }
      this.applyStatus(locked, RmaStatus.RETURN_RECEIVED);
      locked.returnReceivedAt = new Date();
      if (note?.trim()) locked.inspectionNote = note.trim();
      return this.rmaRepo.save(locked, manager);
    });

    await this.notifyBuyerStatus(
      rma,
      'Return received',
      'Seller confirmed they received your return. Inspection is in progress.',
      NotificationType.RMA_RETURN_RECEIVED,
    );

    this.audit.info({
      action: opts?.force ? 'rma.force_return_received' : 'rma.return_received',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'RMA return received; awaiting inspection',
      data: toRmaView(rma),
    };
  }

  async acceptReturn(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
    opts?: { force?: boolean },
  ) {
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (opts?.force) this.assertEscalatedOrReview(existing, actorRoles);
    if (existing.status !== RmaStatus.RETURN_RECEIVED) {
      throw new RmaNotPendingException(
        'RMA must be RETURN_RECEIVED before accept',
      );
    }

    const caseChanges: RefundCaseChange[] = [];
    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.RETURN_RECEIVED) {
        throw new RmaNotPendingException(
          'RMA must be RETURN_RECEIVED before accept',
        );
      }
      this.applyStatus(locked, RmaStatus.REFUND_PENDING);
      if (note?.trim()) locked.inspectionNote = note.trim();
      const saved = await this.rmaRepo.save(locked, manager);
      // C2-1: the refund is owed from here on: open its tracking case in the same transaction
      caseChanges.push(...(await this.openRefundCase(manager, saved, actorId)));
      return saved;
    });
    await this.refundCases.publish(caseChanges);

    await this.notifyBuyerStatus(
      rma,
      'Refund pending',
      (order) =>
        `Seller accepted the return. They will refund you ${formatRefundAmount(order, rma.refundAmount)} outside the app.`,
      NotificationType.RMA_REFUND_PENDING,
    );

    this.audit.info({
      action: opts?.force ? 'rma.force_accept_return' : 'rma.accept_return',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Return accepted; refund is pending outside the app',
      data: toRmaView(rma),
    };
  }

  async rejectReturn(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note: string,
  ) {
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (existing.status !== RmaStatus.RETURN_RECEIVED) {
      throw new RmaNotPendingException(
        'RMA must be RETURN_RECEIVED before reject',
      );
    }
    const reason = note.trim();
    if (reason.length < 3) {
      throw new RmaNotPendingException('Inspection reject reason is required');
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.RETURN_RECEIVED) {
        throw new RmaNotPendingException(
          'RMA must be RETURN_RECEIVED before reject',
        );
      }
      this.applyStatus(locked, RmaStatus.RETURN_REJECTED);
      locked.inspectionNote = reason;
      return this.rmaRepo.save(locked, manager);
    });

    await this.notifyBuyerStatus(
      rma,
      'Return rejected',
      `Seller rejected the returned goods: ${reason}. You may open a dispute.`,
      NotificationType.RMA_RETURN_REJECTED,
    );

    this.audit.info({
      action: 'rma.reject_return',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Return rejected after inspection',
      data: toRmaView(rma),
    };
  }

  async openDispute(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    reason: string,
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (existing.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    if (existing.status !== RmaStatus.RETURN_REJECTED) {
      throw new RmaNotPendingException(
        'Dispute is only allowed after return rejection',
      );
    }
    const disputeReason = reason.trim();
    if (disputeReason.length < 3) {
      throw new RmaNotPendingException('Dispute reason is required');
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.RETURN_REJECTED) {
        throw new RmaNotPendingException(
          'Dispute is only allowed after return rejection',
        );
      }
      this.applyStatus(locked, RmaStatus.DISPUTED);
      locked.disputeReason = disputeReason;
      locked.disputedAt = new Date();
      return this.rmaRepo.save(locked, manager);
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.dispatchRmaNotify(
        NotificationType.RMA_DISPUTED,
        order,
        rma,
        'RMA disputed',
        `Buyer disputed return rejection for order ${order.code}`,
        actorId,
      );
    }

    this.audit.info({
      action: 'rma.open_dispute',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Dispute opened successfully',
      data: toRmaView(rma),
    };
  }

  /**
   * Admin/CS reopen dispute after RETURN_REJECTED or CLOSED (post inspection reject /
   * dispute-window auto-close). Not for abandoned APPROVED→CLOSED (no inspection).
   */
  async reopenDispute(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    reason: string,
  ) {
    const existing = await this.requireRmaForReview(actorId, actorRoles, rmaId);
    const disputeReason = reason.trim();
    if (disputeReason.length < 3) {
      throw new RmaNotPendingException('Dispute reason is required');
    }

    const canFromRejected = existing.status === RmaStatus.RETURN_REJECTED;
    // Goods-return CLOSED (buyer confirmed / admin force-close) sets
    // goodsReturnConfirmedAt — do not reopen into DISPUTED after that.
    const canFromClosed =
      existing.status === RmaStatus.CLOSED &&
      Boolean(existing.inspectionNote) &&
      !existing.goodsReturnConfirmedAt;
    if (!canFromRejected && !canFromClosed) {
      throw new RmaNotPendingException(
        'Reopen dispute only from RETURN_REJECTED or CLOSED after inspection reject (not after goods returned)',
      );
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      const okRejected = locked.status === RmaStatus.RETURN_REJECTED;
      const okClosed =
        locked.status === RmaStatus.CLOSED &&
        Boolean(locked.inspectionNote) &&
        !locked.goodsReturnConfirmedAt;
      if (!okRejected && !okClosed) {
        throw new RmaNotPendingException(
          'Reopen dispute only from RETURN_REJECTED or CLOSED after inspection reject (not after goods returned)',
        );
      }
      this.applyStatus(locked, RmaStatus.DISPUTED);
      locked.disputeReason = disputeReason;
      locked.disputedAt = new Date();
      locked.reviewerId = actorId;
      locked.reviewNote = `Dispute reopened by admin: ${disputeReason}`;
      return this.rmaRepo.save(locked, manager);
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.dispatchRmaNotify(
        NotificationType.RMA_DISPUTED,
        order,
        rma,
        'RMA dispute reopened',
        `Admin reopened dispute for order ${order.code}`,
        actorId,
      );
    }

    this.audit.info({
      action: 'rma.reopen_dispute',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Dispute reopened successfully',
      data: toRmaView(rma),
    };
  }

  async resolveDispute(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    decision: 'REFUND_PENDING' | 'GOODS_RETURN_PENDING' | 'CLOSED',
    note?: string,
  ) {
    const existing = await this.requireRmaForReview(actorId, actorRoles, rmaId);
    if (existing.status !== RmaStatus.DISPUTED) {
      throw new RmaNotPendingException('RMA must be DISPUTED');
    }

    // CLOSED is a legacy alias for uphold-reject → goods return (not terminal).
    const next =
      decision === 'REFUND_PENDING'
        ? RmaStatus.REFUND_PENDING
        : RmaStatus.GOODS_RETURN_PENDING;

    const caseChanges: RefundCaseChange[] = [];
    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.DISPUTED) {
        throw new RmaNotPendingException('RMA must be DISPUTED');
      }
      this.applyStatus(locked, next);
      locked.reviewerId = actorId;
      if (note?.trim()) locked.reviewNote = note.trim();
      locked.decidedAt = new Date();
      const saved = await this.rmaRepo.save(locked, manager);
      if (next === RmaStatus.REFUND_PENDING) {
        caseChanges.push(...(await this.openRefundCase(manager, saved, actorId)));
      }
      return saved;
    });
    await this.refundCases.publish(caseChanges);

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      if (next === RmaStatus.REFUND_PENDING) {
        await this.dispatchRmaNotify(
          NotificationType.RMA_REFUND_PENDING,
          order,
          rma,
          'Dispute resolved',
          `Dispute on order ${order.code} resolved in the buyer's favor. Refund of ${formatRefundAmount(order, rma.refundAmount)} is pending outside the app.`,
          actorId,
        );
      } else {
        await this.notifyGoodsReturnPending(order, rma, actorId);
      }
    }

    this.audit.info({
      action: 'rma.resolve_dispute',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { decision: next },
    });

    return {
      message:
        next === RmaStatus.REFUND_PENDING
          ? 'Dispute resolved — refund pending'
          : 'Dispute upheld — seller must return goods to buyer',
      data: toRmaView(rma),
    };
  }

  /** Seller ships rejected goods back to buyer (after uphold / dispute window). */
  async shipGoodsToBuyer(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    input: { trackingCode: string; carrier?: string; note?: string },
  ) {
    const tracking = input.trackingCode?.trim();
    if (!tracking || tracking.length < 3) {
      throw new RmaNotPendingException('Goods-return tracking code is required');
    }

    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (existing.status !== RmaStatus.GOODS_RETURN_PENDING) {
      throw new RmaNotPendingException(
        'RMA must be GOODS_RETURN_PENDING before shipping goods back',
      );
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.GOODS_RETURN_PENDING) {
        throw new RmaNotPendingException(
          'RMA must be GOODS_RETURN_PENDING before shipping goods back',
        );
      }
      this.applyStatus(locked, RmaStatus.GOODS_RETURN_SHIPPED);
      locked.goodsReturnTrackingCode = tracking;
      locked.goodsReturnCarrier = input.carrier?.trim() || null;
      locked.goodsReturnShippedAt = new Date();
      if (input.note?.trim()) locked.reviewNote = input.note.trim();
      return this.rmaRepo.save(locked, manager);
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.dispatchRmaNotify(
        NotificationType.RMA_GOODS_RETURN_SHIPPED,
        order,
        rma,
        'Goods shipped back',
        `Seller shipped items back for order ${order.code}. Tracking: ${tracking}. Confirm when received.`,
      );
    }

    this.audit.info({
      action: 'rma.goods_return_shipped',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { tracking },
    });

    return {
      message: 'Goods return shipment marked — awaiting buyer confirm',
      data: toRmaView(rma),
    };
  }

  /**
   * Buyer: not received / wrong tracking while GOODS_RETURN_SHIPPED.
   * Escalates immediately to Admin/CS + notifies seller (no 7-day wait).
   */
  async reportGoodsReturnIssue(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    reason: string,
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const note = reason.trim();
    if (note.length < 3) {
      throw new RmaNotPendingException('Issue reason is required');
    }

    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (existing.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    if (existing.status !== RmaStatus.GOODS_RETURN_SHIPPED) {
      throw new RmaNotPendingException(
        'Report issue only while GOODS_RETURN_SHIPPED',
      );
    }

    const alreadyReported = Boolean(existing.goodsReturnIssueAt);
    const sameNote =
      alreadyReported &&
      (existing.goodsReturnIssueNote ?? '').trim() === note;

    // Idempotent: identical re-report returns current state without spam.
    if (sameNote) {
      return {
        message: 'Issue already reported — support and seller were notified',
        data: toRmaView(existing),
      };
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.GOODS_RETURN_SHIPPED) {
        throw new RmaNotPendingException(
          'Report issue only while GOODS_RETURN_SHIPPED',
        );
      }
      // Update note; keep first issue timestamp / escalate for audit trail.
      locked.goodsReturnIssueNote = note;
      locked.goodsReturnIssueAt = locked.goodsReturnIssueAt ?? new Date();
      locked.escalatedAt = locked.escalatedAt ?? new Date();
      locked.statusChangedAt = new Date();
      return this.rmaRepo.save(locked, manager);
    });

    // Only notify on the first report — later note edits stay silent.
    const order = alreadyReported
      ? null
      : await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.dispatchRmaNotify(
        NotificationType.RMA_GOODS_RETURN_ISSUE,
        order,
        rma,
        'RMA goods-return issue',
        `Buyer reported not received / wrong tracking on order ${order.code}: ${note}`,
        actorId,
      );
    }

    this.audit.info({
      action: 'rma.goods_return_issue',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { note, alreadyReported, notified: !alreadyReported },
    });

    return {
      message: alreadyReported
        ? 'Issue note updated (support already notified)'
        : 'Issue reported — support and seller have been notified',
      data: toRmaView(rma),
    };
  }

  /** Seller corrects / updates goods-return tracking (PENDING or SHIPPED). */
  async updateGoodsReturnTracking(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    input: { trackingCode: string; carrier?: string; note?: string },
  ) {
    const tracking = input.trackingCode?.trim();
    if (!tracking || tracking.length < 3) {
      throw new RmaNotPendingException('Goods-return tracking code is required');
    }

    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (
      existing.status !== RmaStatus.GOODS_RETURN_PENDING &&
      existing.status !== RmaStatus.GOODS_RETURN_SHIPPED
    ) {
      throw new RmaNotPendingException(
        'Tracking can only be updated on goods-return path',
      );
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (
        locked.status !== RmaStatus.GOODS_RETURN_PENDING &&
        locked.status !== RmaStatus.GOODS_RETURN_SHIPPED
      ) {
        throw new RmaNotPendingException(
          'Tracking can only be updated on goods-return path',
        );
      }
      const wasPending = locked.status === RmaStatus.GOODS_RETURN_PENDING;
      const notifyCsTrackingFix =
        !wasPending && Boolean(locked.escalatedAt);
      if (wasPending) {
        this.applyStatus(locked, RmaStatus.GOODS_RETURN_SHIPPED);
        locked.goodsReturnShippedAt = new Date();
      } else {
        // Keep escalatedAt if buyer already reported an issue — CS can still
        // force-close until the case is resolved.
        locked.statusChangedAt = new Date();
      }
      locked.goodsReturnTrackingCode = tracking;
      locked.goodsReturnCarrier = input.carrier?.trim() || null;
      if (input.note?.trim()) locked.reviewNote = input.note.trim();
      return {
        rma: await this.rmaRepo.save(locked, manager),
        notifyCsTrackingFix,
      };
    });

    const { rma, notifyCsTrackingFix } = saved;
    const order = await this.orderRepo.findById(rma.orderId);
    if (order) {
      await this.dispatchRmaNotify(
        NotificationType.RMA_GOODS_RETURN_SHIPPED,
        order,
        rma,
        'Goods-return tracking updated',
        `Seller updated return tracking for order ${order.code}: ${tracking}. Confirm when you receive the package.`,
        actorId,
      );
      if (notifyCsTrackingFix) {
        await this.dispatchRmaNotify(
          NotificationType.RMA_GOODS_RETURN_ISSUE,
          order,
          rma,
          'Seller updated goods-return tracking',
          `Order ${order.code}: seller corrected tracking to ${tracking}. Case remains escalated until buyer confirms or CS closes.`,
          actorId,
        );
      }
    }

    this.audit.info({
      action: 'rma.goods_return_tracking_update',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { tracking, notifyCsTrackingFix },
    });

    return {
      message: 'Goods-return tracking updated',
      data: toRmaView(rma),
    };
  }

  /** Buyer confirms goods received back → CLOSED + order DELIVERED. */
  async confirmGoodsReceived(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (existing.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    if (existing.status !== RmaStatus.GOODS_RETURN_SHIPPED) {
      throw new RmaNotPendingException(
        'RMA must be GOODS_RETURN_SHIPPED before confirming goods',
      );
    }

    const { rma, order } = await this.closeWithGoodsReturned(
      actorId,
      rmaId,
      note ?? 'Buyer confirmed goods returned',
    );

    this.audit.info({
      action: 'rma.goods_return_confirmed',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Goods return confirmed — RMA closed',
      data: { ...toRmaView(rma), orderStatus: order.status },
    };
  }

  /**
   * Admin force-close goods-return path after escalate
   * (seller returned offline / buyer unresponsive).
   */
  async forceCloseGoodsReturned(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    const existing = await this.requireRmaForReview(actorId, actorRoles, rmaId);
    if (
      existing.status !== RmaStatus.GOODS_RETURN_PENDING &&
      existing.status !== RmaStatus.GOODS_RETURN_SHIPPED
    ) {
      throw new RmaNotPendingException(
        'Only GOODS_RETURN_PENDING / GOODS_RETURN_SHIPPED can be force-closed',
      );
    }
    this.assertEscalatedOrReview(existing, actorRoles);
    if (!note?.trim()) {
      throw new RmaNotPendingException(
        'Force close goods-return requires an audit note',
      );
    }

    const { rma, order } = await this.closeWithGoodsReturned(
      actorId,
      rmaId,
      note.trim(),
    );

    this.audit.info({
      action: 'rma.force_goods_return_closed',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Goods-return path force-closed',
      data: { ...toRmaView(rma), orderStatus: order.status },
    };
  }

  async markRefundSent(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
    opts?: { force?: boolean; caseNote?: string },
  ) {
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    await this.assertShopOrReviewAccess(actorId, actorRoles, existing.shopId);
    if (opts?.force) this.assertEscalatedOrReview(existing, actorRoles);
    if (existing.status !== RmaStatus.REFUND_PENDING) {
      throw new RmaNotPendingException(
        'RMA must be REFUND_PENDING before marking refund sent',
      );
    }
    if (!existing.refundProofUrl && !opts?.force) {
      throw new RmaNotPendingException(
        'Upload refund transfer proof before marking refund sent',
      );
    }
    if (opts?.force && !existing.refundProofUrl && !note?.trim()) {
      throw new RmaNotPendingException(
        'Force refund-sent without proof requires an audit note',
      );
    }

    const caseChanges: RefundCaseChange[] = [];
    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.REFUND_PENDING) {
        throw new RmaNotPendingException(
          'RMA must be REFUND_PENDING before marking refund sent',
        );
      }
      if (!locked.refundProofUrl && !opts?.force) {
        throw new RmaNotPendingException(
          'Upload refund transfer proof before marking refund sent',
        );
      }
      if (locked.refundAmount == null) {
        // Legacy rows approved before S3: fill the record now.
        const order = await manager.findOne(Order, {
          where: { id: locked.orderId },
        });
        if (order?.total != null) {
          locked.refundAmount = order.total;
          locked.refundCurrency = order.currency;
        }
      }
      this.applyStatus(locked, RmaStatus.REFUND_SENT);
      if (note?.trim()) locked.reviewNote = note.trim();
      const saved = await this.rmaRepo.save(locked, manager);
      // C2-1: mirror "seller says it transferred the refund" into the case, same transaction
      caseChanges.push(
        ...(await this.refundCases.syncRmaSent(
          manager,
          saved,
          {
            id: actorId,
            roles: actorRoles,
            isShopOwner: await this.refundCases.isShopOwner(
              manager,
              saved.shopId,
              actorId,
            ),
          },
          opts?.caseNote ?? (note?.trim() || null),
        )),
      );
      return saved;
    });
    await this.refundCases.publish(caseChanges);

    await this.notifyBuyerStatus(
      rma,
      'Refund sent',
      (order) =>
        `Seller marked the refund of ${formatRefundAmount(order, rma.refundAmount)} as sent with transfer proof. Please confirm when you receive the money.`,
      NotificationType.RMA_REFUND_SENT,
    );

    this.audit.info({
      action: opts?.force ? 'rma.force_refund_sent' : 'rma.refund_sent',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { hasProof: Boolean(rma.refundProofUrl) },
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
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const existing = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (existing.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    // the buyer who also owns the shop cannot close their own refund (admin force-complete stays possible)
    if (
      await this.refundCases.isShopOwner(
        this.dataSource.manager,
        existing.shopId,
        actorId,
      )
    ) {
      throw selfDealing();
    }
    if (existing.status !== RmaStatus.REFUND_SENT) {
      throw new RmaNotPendingException(
        'RMA must be REFUND_SENT before completion',
      );
    }

    const { rma, order, partial } = await this.completeRefundPath(
      actorId,
      actorRoles,
      rmaId,
      note ?? 'Buyer confirmed refund received',
    );

    this.audit.info({
      action: 'rma.completed',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { partial, refundAmount: rma.refundAmount },
    });

    return {
      message: 'RMA completed successfully',
      data: { ...toRmaView(rma), orderStatus: order.status },
    };
  }

  /** Admin force-complete after SLA escalate (or stuck money path). */
  async forceComplete(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
    /** what the refund CASE event records (an admin override reason stays out of the party-visible RMA note) */
    caseNote?: string,
  ) {
    const existing = await this.requireRmaForReview(actorId, actorRoles, rmaId);
    if (!FORCE_COMPLETE_FROM.includes(existing.status)) {
      throw new RmaNotPendingException(
        'Only REFUND_SENT / REFUND_PENDING / DISPUTED can be force-completed',
      );
    }
    if (
      existing.status !== RmaStatus.REFUND_SENT &&
      !existing.escalatedAt
    ) {
      throw new RmaEscalationRequiredException(
        'Force complete from this status requires prior SLA escalation',
      );
    }

    const { rma, order, partial } = await this.completeRefundPath(
      actorId,
      actorRoles,
      rmaId,
      note ?? 'Admin force-completed refund',
      {
        allowFrom: FORCE_COMPLETE_FROM,
        setRefundPendingOrder: true,
        caseNote,
      },
    );

    this.audit.info({
      action: 'rma.force_complete',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
      meta: { partial, refundAmount: rma.refundAmount },
    });

    return {
      message: 'RMA force-completed successfully',
      data: { ...toRmaView(rma), orderStatus: order.status },
    };
  }

  /** Admin closes abandoned APPROVED RMA (buyer never shipped). */
  async forceCloseAbandoned(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note?: string,
  ) {
    const existing = await this.requireRmaForReview(actorId, actorRoles, rmaId);
    if (existing.status !== RmaStatus.APPROVED) {
      throw new RmaNotPendingException('Only APPROVED RMA can be abandoned-closed');
    }
    if (!existing.escalatedAt) {
      throw new RmaEscalationRequiredException('Requires prior SLA escalation');
    }

    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      this.applyStatus(locked, RmaStatus.CLOSED);
      locked.reviewerId = actorId;
      locked.reviewNote = note?.trim() || 'Closed: buyer did not ship return';
      locked.decidedAt = new Date();

      const order = await manager.findOne(Order, {
        where: { id: locked.orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (order && order.status === OrderStatus.REFUND_APPROVED) {
        const from = order.status;
        order.status = OrderStatus.DELIVERED;
        await this.orderRepo.save(order, manager);
        await this.historyRepo.insert(
          {
            orderId: order.id,
            fromStatus: from,
            toStatus: OrderStatus.DELIVERED,
            actorId,
            note: 'RMA abandoned — restore DELIVERED',
          },
          manager,
        );
      }

      return this.rmaRepo.save(locked, manager);
    });

    await this.salesEligibility.markEligibleIfReady(rma.orderId);

    this.audit.info({
      action: 'rma.force_close_abandoned',
      outcome: 'success',
      actorId,
      resourceType: 'rma',
      resourceId: rma.id,
    });

    return {
      message: 'Abandoned RMA closed',
      data: toRmaView(rma),
    };
  }

  /** Auto-close RETURN_REJECTED when buyer never disputes → seller must return goods. */
  async autoCloseReturnRejected(rmaId: string): Promise<RmaRequest> {
    const rma = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new RmaNotFoundException();
      if (locked.status !== RmaStatus.RETURN_REJECTED) {
        return locked;
      }
      this.applyStatus(locked, RmaStatus.GOODS_RETURN_PENDING);
      locked.reviewNote =
        locked.reviewNote ??
        'Dispute window expired — seller must return goods to buyer';
      return this.rmaRepo.save(locked, manager);
    });

    const order = await this.orderRepo.findById(rma.orderId);
    if (order && rma.status === RmaStatus.GOODS_RETURN_PENDING) {
      await this.notifyGoodsReturnPending(order, rma);
    }

    this.audit.info({
      action: 'rma.auto_goods_return_pending',
      outcome: 'success',
      resourceType: 'rma',
      resourceId: rma.id,
    });
    return rma;
  }

  async escalateStale(rma: RmaRequest, reason: string): Promise<RmaRequest> {
    if (rma.escalatedAt) return rma;
    // The RMA was loaded earlier by the SLA batch: a full save would write its stale status back over a newer
    // one (a COMPLETED RMA reverted to REFUND_SENT). Stamp only escalated_at, and only if the row is still in
    // the status we saw and not escalated; otherwise someone moved it and there is nothing to escalate.
    const changed = await this.rmaRepo.patchIf(
      rma.id,
      [rma.status],
      { escalatedAt: new Date() },
      { notEscalated: true },
    );
    const saved = (await this.rmaRepo.findById(rma.id)) ?? rma;
    if (!changed) return saved;

    const order = await this.orderRepo.findById(saved.orderId);
    if (order) {
      await this.dispatchRmaNotify(
        NotificationType.RMA_ESCALATED,
        order,
        saved,
        'RMA escalated',
        `RMA for order ${order.code} escalated: ${reason}`,
      );
    }

    this.audit.info({
      action: 'rma.escalate',
      outcome: 'success',
      resourceType: 'rma',
      resourceId: saved.id,
      meta: { reason },
    });

    return saved;
  }

  // --- helpers ---

  private applyStatus(rma: RmaRequest, status: RmaStatus): void {
    rma.status = status;
    rma.statusChangedAt = new Date();
    rma.escalatedAt = null;
  }

  /** Terminal no-refund path after goods are back with buyer. */
  private async closeWithGoodsReturned(
    actorId: string,
    rmaId: string,
    note: string,
  ): Promise<{ rma: RmaRequest; order: Order }> {
    const result = await this.dataSource.transaction(async (manager) => {
      const rma = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rma) throw new RmaNotFoundException();
      if (
        rma.status !== RmaStatus.GOODS_RETURN_PENDING &&
        rma.status !== RmaStatus.GOODS_RETURN_SHIPPED
      ) {
        throw new RmaNotPendingException(
          'RMA must be on goods-return path before close',
        );
      }

      const order = await manager.findOne(Order, {
        where: { id: rma.orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();

      this.applyStatus(rma, RmaStatus.CLOSED);
      rma.reviewNote = note;
      rma.decidedAt = new Date();
      rma.goodsReturnConfirmedAt = new Date();
      rma.reviewerId = rma.reviewerId ?? actorId;
      const savedRma = await this.rmaRepo.save(rma, manager);

      if (order.status === OrderStatus.REFUND_APPROVED) {
        const from = order.status;
        order.status = OrderStatus.DELIVERED;
        await this.orderRepo.save(order, manager);
        await this.historyRepo.insert(
          {
            orderId: order.id,
            fromStatus: from,
            toStatus: OrderStatus.DELIVERED,
            actorId,
            note: 'RMA closed — goods returned to buyer; restore DELIVERED',
          },
          manager,
        );
      }

      return { rma: savedRma, order };
    });

    // after commit: a notification needs its own DB connection
    await this.dispatchRmaNotify(
      NotificationType.RMA_CLOSED,
      result.order,
      result.rma,
      'Return closed',
      `Return for order ${result.order.code} is closed.`,
      actorId,
    );

    // RMA no longer active — may become sales-eligible if window already passed.
    await this.salesEligibility.markEligibleIfReady(result.order.id);
    return result;
  }

  private async notifyGoodsReturnPending(
    order: Order,
    rma: RmaRequest,
    skipUserId?: string | null,
  ): Promise<void> {
    await this.dispatchRmaNotify(
      NotificationType.RMA_GOODS_RETURN_PENDING,
      order,
      rma,
      'Goods will be returned',
      `No refund for order ${order.code}. Seller must ship the goods back to the buyer.`,
      skipUserId,
    );
  }

  private async completeRefundPath(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
    note: string,
    opts?: {
      allowFrom?: RmaStatus[];
      setRefundPendingOrder?: boolean;
      caseNote?: string;
    },
  ): Promise<{ rma: RmaRequest; order: Order; partial: boolean }> {
    const allowFrom = opts?.allowFrom ?? [RmaStatus.REFUND_SENT];
    const caseChanges: RefundCaseChange[] = [];

    const result = await this.dataSource.transaction(async (manager) => {
      const rma = await manager.findOne(RmaRequest, {
        where: { id: rmaId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rma) throw new RmaNotFoundException();
      if (!allowFrom.includes(rma.status)) {
        throw new RmaNotPendingException(
          `RMA must be ${allowFrom.join(' or ')} before completion`,
        );
      }

      const order = await manager.findOne(Order, {
        where: { id: rma.orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();

      if (
        order.status !== OrderStatus.REFUND_APPROVED &&
        order.status !== OrderStatus.REFUNDED
      ) {
        const allowDeliveredForce =
          Boolean(opts?.setRefundPendingOrder) &&
          order.status === OrderStatus.DELIVERED;
        if (!allowDeliveredForce) {
          throw new OrderInvalidTransitionException(
            'Order must be REFUND_APPROVED before REFUNDED',
          );
        }
      }

      // MQ-02: new refunds are always whole. The partial branch only serves rows approved before MQ-02 with a smaller amount.
      // R3: a refund below what is left of the order total is PARTIAL. The order
      // goes back to DELIVERED (same pattern as a closed RMA) and keeps its sales
      // eligibility: no REFUNDED status, no clearOnRefund. Its commissions are
      // reversed in proportion (C1-1, ORDER_REFUNDED_EVENT after commit).
      // Legacy rows without an amount stay full.
      let partial = false;
      if (rma.refundAmount != null && order.total != null) {
        const priorCents = await this.rmaRepo.sumCompletedRefundCents(
          order.id,
          rma.id,
          manager,
        );
        partial = !isFullRefund(
          moneyToCents(order.total),
          priorCents,
          moneyToCents(rma.refundAmount),
        );
      }

      if (partial) {
        if (order.status === OrderStatus.REFUND_APPROVED) {
          const fromStatus = order.status;
          order.status = OrderStatus.DELIVERED;
          await this.orderRepo.save(order, manager);
          await this.historyRepo.insert(
            {
              orderId: order.id,
              fromStatus,
              toStatus: OrderStatus.DELIVERED,
              actorId,
              note: `Partial refund ${rma.refundAmount} completed — order stays DELIVERED`,
            },
            manager,
          );
        }
      } else {
        if (order.status !== OrderStatus.REFUNDED) {
          const fromStatus = order.status;
          order.status = OrderStatus.REFUNDED;
          await this.orderRepo.save(order, manager);
          await this.historyRepo.insert(
            {
              orderId: order.id,
              fromStatus,
              toStatus: OrderStatus.REFUNDED,
              actorId,
              note,
            },
            manager,
          );
        }

        await this.salesEligibility.clearOnRefund(order.id, manager);
      }

      if (rma.refundAmount == null && order.total != null) {
        // Legacy rows approved before S3 and closed without refund-sent.
        rma.refundAmount = order.total;
        rma.refundCurrency = order.currency;
      }
      this.applyStatus(rma, RmaStatus.COMPLETED);
      rma.reviewNote = note;
      rma.decidedAt = new Date();
      const savedRma = await this.rmaRepo.save(rma, manager);

      // C2-1: the case confirms and closes in the same transaction as the RMA completion
      caseChanges.push(
        ...(await this.refundCases.syncRmaCompleted(
          manager,
          savedRma,
          order,
          { id: actorId, roles: actorRoles },
          opts?.caseNote ?? note,
        )),
      );

      return { rma: savedRma, order, partial };
    });

    await this.refundCases.publish(caseChanges);

    // after commit: a notification needs its own DB connection.
    // Buyer confirming their own refund already gets a success toast — skip echo.
    if (result.order.buyerId !== actorId) {
      const amount = formatRefundAmount(result.order, result.rma.refundAmount);
      await this.orderNotify.toUser(
        result.order.buyerId,
        'Refund completed',
        result.partial
          ? `Order ${result.order.code} partial refund of ${amount} is complete.`
          : `Order ${result.order.code} refund of ${amount} is complete.`,
        NotificationType.RMA_REFUND_COMPLETED,
        {
          orderId: result.order.id,
          shopId: result.order.shopId,
          rmaId: result.rma.id,
          refundAmount: amount,
        },
      );
    }

    // C1-1: after commit (the reversal reads the committed refund sum), for a
    // full AND a partial refund. A lost event is caught by the hourly sweep
    // (CommissionLedgerService.retryPendingReversals).
    this.events.emit(ORDER_REFUNDED_EVENT, {
      orderId: result.order.id,
      buyerId: result.order.buyerId,
      shopId: result.order.shopId,
      rmaId: result.rma.id,
    } satisfies OrderRefundedPayload);

    // A partial completion never touches orders.sales_eligible_at (markEligibleIfReady
    // would backdate it); the regular eligibility job decides later, as for any DELIVERED order.
    return result;
  }

  /** C2-1: open the tracking case of an RMA whose refund is now owed (idempotent on the RMA id). */
  private async openRefundCase(
    manager: EntityManager,
    rma: RmaRequest,
    actorId: string | null,
  ): Promise<RefundCaseChange[]> {
    const order = await manager.findOne(Order, { where: { id: rma.orderId } });
    return order ? this.refundCases.ensureForRma(manager, rma, order, actorId) : [];
  }

  private async listEnriched(
    filter: Parameters<RmaRepository['list']>[0],
  ) {
    const result = await this.rmaRepo.list(filter);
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

  private async getEnriched(rmaId: string) {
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

  private async requireRma(rmaId: string): Promise<RmaRequest> {
    const rma = await this.rmaRepo.findById(rmaId);
    if (!rma) throw new RmaNotFoundException();
    return rma;
  }

  /** requireRma for buyer / seller routes: a stranger gets the same 404 as for an unknown id. */
  private async requireOwnRma(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
  ): Promise<RmaRequest> {
    const rma = await this.requireRma(rmaId);
    await this.access.hideFromStrangers(actorId, actorRoles, rma, new RmaNotFoundException());
    return rma;
  }

  /** N1 helpers for the refund-case desk, which already depends on this service: the shop a bound staff account is limited to (null = none). */
  staffShopLimit(actorId: string, actorRoles: UserRole[]): Promise<string | null> {
    return this.access.resolveStaffListShopId(actorId, actorRoles);
  }

  /** N1: 404 when a staff account bound to another shop asks for a refund case of this shop. */
  async assertStaffShopOrNotFound(actorId: string, actorRoles: UserRole[], shopId: string): Promise<void> {
    const bound = await this.access.resolveStaffListShopId(actorId, actorRoles);
    if (bound && bound !== shopId) throw new RmaNotFoundException();
  }

  /** Review-scope desk (admin / CS / warehouse): the RMA, unless a staff member bound to another shop asks for it (N1). */
  private async requireRmaForReview(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
  ): Promise<RmaRequest> {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);
    const existing = await this.requireRma(rmaId);
    await this.access.assertStaffShopConfinement(actorId, actorRoles, existing.shopId);
    return existing;
  }

  private async assertShopOrReviewAccess(
    actorId: string,
    actorRoles: UserRole[],
    shopId: string,
  ): Promise<void> {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    await this.access.assertResourceAccess({
      actorId,
      actorRoles,
      permission: Permission.PROCESS_RMA,
      shopId,
      allowApprove: true,
    });
  }

  private assertEscalatedOrReview(
    rma: RmaRequest,
    actorRoles: UserRole[],
  ): void {
    this.access.requireReviewScope(actorRoles, Permission.PROCESS_RMA);
    if (!rma.escalatedAt) {
      throw new RmaEscalationRequiredException(
        'Force action requires prior SLA escalation',
      );
    }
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

  private async assertBuyerOpenRequestRma(
    actorId: string,
    actorRoles: UserRole[],
    rmaId: string,
  ): Promise<RmaRequest> {
    this.access.requirePermission(actorRoles, Permission.PROCESS_RMA);
    const rma = await this.requireOwnRma(actorId, actorRoles, rmaId);
    if (rma.buyerId !== actorId) {
      throw new ForbiddenActionException();
    }
    if (!isRmaOpenRequest(rma.status)) {
      throw new RmaNotPendingException();
    }
    return rma;
  }

  private async notifySellerAndCs(
    order: Order,
    rma: RmaRequest,
    skipUserId?: string | null,
  ): Promise<void> {
    await this.orderNotify.dispatch({
      type: NotificationType.RMA_NEW,
      meta: { orderId: order.id, shopId: order.shopId, rmaId: rma.id },
      context: {
        shopId: order.shopId,
        buyerId: rma.buyerId,
        skipUserId,
        title: 'New RMA request',
        body: `Buyer opened RMA for order ${order.code}`,
      },
    });
  }

  private async notifyBuyerDecision(
    rma: RmaRequest,
    order: Order,
    approved: boolean,
  ): Promise<void> {
    await this.dispatchRmaNotify(
      approved ? NotificationType.RMA_APPROVED : NotificationType.RMA_REJECTED,
      order,
      rma,
      approved ? 'RMA approved' : 'RMA rejected',
      approved
        ? `RMA for order ${order.code} was approved. Refund: ${formatRefundAmount(order, rma.refundAmount)}. Please ship the return with tracking.`
        : `RMA for order ${order.code} was rejected${rma.reviewNote ? `: ${rma.reviewNote}` : ''}`,
    );
  }

  private async notifyBuyerStatus(
    rma: RmaRequest,
    title: string,
    body: string | ((order: Order) => string),
    type: NotificationType,
  ): Promise<void> {
    const order = await this.orderRepo.findById(rma.orderId);
    if (!order) return;
    await this.dispatchRmaNotify(
      type,
      order,
      rma,
      title,
      typeof body === 'function' ? body(order) : body,
    );
  }

  private async notifyAccountants(
    order: Order,
    rma: RmaRequest,
    skipUserId?: string | null,
  ): Promise<void> {
    const amount = formatRefundAmountWithTwd(order, rma.refundAmount);
    await this.orderNotify.dispatch({
      type: NotificationType.RMA_APPROVED_EXTERNAL_REFUND,
      meta: { orderId: order.id, shopId: order.shopId, rmaId: rma.id, refundAmount: amount },
      context: {
        skipUserId,
        title: 'RMA approved — external refund',
        body: `Order ${order.code}: refund via bank ${rma.bankInfo.bankName} / ${maskAccountNumber(rma.bankInfo.accountNumber)} (amount ${amount})`,
      },
    });
  }

  private async dispatchRmaNotify(
    type: NotificationType,
    order: Order,
    rma: RmaRequest,
    title: string,
    body: string,
    skipUserId?: string | null,
  ): Promise<void> {
    const isRefundNotice =
      type === NotificationType.RMA_REFUND_PENDING || type === NotificationType.RMA_REFUND_SENT;
    await this.orderNotify.dispatch({
      type,
      meta: {
        orderId: order.id,
        shopId: order.shopId,
        rmaId: rma.id,
        // the web renders its own translated text: it needs the figure from here
        ...(isRefundNotice ? { refundAmount: formatRefundAmount(order, rma.refundAmount) } : {}),
      },
      context: {
        shopId: order.shopId,
        buyerId: rma.buyerId,
        skipUserId,
        title,
        body,
      },
    });
  }
}
