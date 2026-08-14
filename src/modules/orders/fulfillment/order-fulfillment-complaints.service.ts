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
import { UsersService } from '../../users/users.service';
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
    private readonly usersService: UsersService,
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

  async listOpen(actorRoles: UserRole[]) {
    this.access.requireAllScope(actorRoles, Permission.VIEW_ORDER);
    const rows = await this.complaints.find({
      where: { status: OrderFulfillmentComplaintStatus.OPEN },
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

  async escalatePaidNoShip(order: Order): Promise<Order> {
    order.fulfillmentEscalatedAt = new Date();
    const saved = await this.orderRepo.save(order);
    await this.notifyEscalation(saved, 'Paid order has no shipping progress');

    this.audit.info({
      action: 'order.fulfillment.escalate',
      outcome: 'success',
      resourceType: 'order',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    return saved;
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
    await this.orderNotify.toShopOwner(
      order.shopId,
      'Fulfillment escalation',
      `Order ${order.code}: ${reason}.`,
      NotificationType.ORDER_FULFILLMENT_ESCALATED,
      { orderId: order.id, shopId: order.shopId },
    );

    const [admins, superAdmins, csUsers] = await Promise.all([
      this.usersService.findActiveByRole(UserRole.ADMIN),
      this.usersService.findActiveByRole(UserRole.SUPER_ADMIN),
      this.usersService.findActiveByRole(UserRole.CS),
    ]);
    const recipients = new Set(
      [...admins, ...superAdmins, ...csUsers].map((u) => u.id),
    );
    await this.orderNotify.toUsers(
      recipients,
      'Fulfillment escalation',
      `Order ${order.code}: ${reason}.`,
      NotificationType.ORDER_FULFILLMENT_ESCALATED,
      { orderId: order.id, shopId: order.shopId },
    );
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
