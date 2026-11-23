import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, Repository } from 'typeorm';
import {
  ORDER_PAID_NO_SHIP_HOURS,
} from '../../../common/constants/order.constants';
import { NotificationType } from '../../../common/constants/notification-type';
import { OrderStatus } from '../../../common/constants/order-status';
import { Permission } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import { OrderNotFoundException } from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import {
  OrderFulfillmentComplaint,
  OrderFulfillmentComplaintStatus,
} from '../entities/order-fulfillment-complaint.entity';
import { Order } from '../entities/order.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderRepository } from '../shared/order.repository';

const BUYER_COMPLAINT_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
] as const;

const CRON_ESCALATION_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
] as const;

@Injectable()
export class OrderFulfillmentComplaintsService {
  constructor(
    @InjectRepository(OrderFulfillmentComplaint)
    private readonly complaints: Repository<OrderFulfillmentComplaint>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    private readonly orderRepo: OrderRepository,
    private readonly access: OrderAccessService,
    private readonly orderNotify: OrderNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async createBuyerComplaint(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
  ) {
    this.access.requirePermission(actorRoles, Permission.VIEW_ORDER);

    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundException();
    await this.access.assertResourceAccess({
      actorId,
      actorRoles,
      permission: Permission.VIEW_ORDER,
      buyerId: order.buyerId,
      shopId: order.shopId,
      deniedAs: 'not_found',
    });
    if (order.buyerId !== actorId) {
      throw new BadRequestException('Only the buyer can file this complaint');
    }
    this.assertComplaintAllowed(order);

    const complaint = await this.complaints.save(
      this.complaints.create({
        orderId: order.id,
        buyerId: order.buyerId,
        shopId: order.shopId,
        reason: reason.trim(),
        status: OrderFulfillmentComplaintStatus.OPEN,
      }),
    );

    await this.notifyEscalation(order, 'Buyer reported no shipping progress');

    this.audit.info({
      action: 'order.fulfillment_complaint.create',
      outcome: 'success',
      actorId,
      resourceType: 'order_fulfillment_complaint',
      resourceId: complaint.id,
      meta: { orderId: order.id, shopId: order.shopId },
    });

    return {
      message: 'Fulfillment complaint submitted successfully',
      data: toComplaintView(complaint),
    };
  }

  async listOpen(actorId: string, actorRoles: UserRole[]) {
    this.access.requireAllScope(actorRoles, Permission.VIEW_ORDER);
    // N1: staff bound to a shop see that shop's complaints only
    const boundShopId = await this.access.resolveStaffListShopId(actorId, actorRoles);
    const rows = await this.complaints.find({
      where: {
        status: OrderFulfillmentComplaintStatus.OPEN,
        ...(boundShopId ? { shopId: boundShopId } : {}),
      },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    return {
      message: 'Open fulfillment complaints retrieved successfully',
      data: rows.map(toComplaintView),
    };
  }

  async findPaidNoShipOverdue(before: Date, limit = 100): Promise<Order[]> {
    return this.orders.find({
      where: {
        status: In([...CRON_ESCALATION_STATUSES]),
        paidAt: LessThan(before),
        fulfillmentEscalatedAt: IsNull(),
      },
      order: { paidAt: 'ASC' },
      take: limit,
    });
  }

  /**
   * Cron: flag a paid order with no shipping progress. `order` came from a
   * list read earlier and may be stale (cancelled, shipped, already
   * escalated), so the row is re-read under lock before saving.
   */
  async escalatePaidNoShip(order: Order): Promise<Order> {
    const { current, escalated } = await this.orders.manager.transaction(
      async (manager) => {
        const locked = await manager.findOne(Order, {
          where: { id: order.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (
          !locked ||
          !CRON_ESCALATION_STATUSES.includes(locked.status) ||
          locked.fulfillmentEscalatedAt
        ) {
          return { current: locked ?? order, escalated: false };
        }
        locked.fulfillmentEscalatedAt = new Date();
        return {
          current: await manager.save(Order, locked),
          escalated: true,
        };
      },
    );
    if (!escalated) return current;

    await this.notifyEscalation(current, 'Paid order has no shipping progress');

    this.audit.info({
      action: 'order.fulfillment.escalate',
      outcome: 'success',
      resourceType: 'order',
      resourceId: current.id,
      meta: { shopId: current.shopId },
    });

    return current;
  }

  private assertComplaintAllowed(order: Order): void {
    if (!BUYER_COMPLAINT_STATUSES.includes(order.status)) {
      throw new BadRequestException(
        'Fulfillment complaint is only allowed before shipment',
      );
    }
    if (order.status === OrderStatus.PAID) return;
    if (!order.paidAt) {
      throw new BadRequestException('Order must be paid before complaint');
    }
    const ageMs = Date.now() - order.paidAt.getTime();
    const slaMs = ORDER_PAID_NO_SHIP_HOURS * 60 * 60 * 1000;
    if (ageMs < slaMs) {
      throw new BadRequestException(
        `Fulfillment complaint is available after ${ORDER_PAID_NO_SHIP_HOURS} hours`,
      );
    }
  }

  private async notifyEscalation(order: Order, reason: string): Promise<void> {
    await this.orderNotify.dispatch({
      type: NotificationType.ORDER_FULFILLMENT_ESCALATED,
      meta: { orderId: order.id, shopId: order.shopId },
      context: {
        shopId: order.shopId,
        buyerId: order.buyerId,
        title: 'Fulfillment escalation',
        body: `Order ${order.code}: ${reason}.`,
      },
    });
  }
}

function toComplaintView(row: OrderFulfillmentComplaint) {
  return {
    id: row.id,
    orderId: row.orderId,
    buyerId: row.buyerId,
    shopId: row.shopId,
    reason: row.reason,
    status: row.status,
    createdAt: row.createdAt,
  };
}
