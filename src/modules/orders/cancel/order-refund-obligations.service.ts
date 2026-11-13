import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrderNotFoundException } from '../../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../../common/pagination';
import { UsersService } from '../../users/users.service';
import {
  OrderRefundObligation,
  RefundObligationStatus,
} from '../entities/order-refund-obligation.entity';
import { OrderRepository } from '../shared/order.repository';

/**
 * Read-only view of M9 refund obligations for finance staff. Marking an
 * obligation refunded is deliberately not here: it awaits a client decision.
 */
@Injectable()
export class OrderRefundObligationsService {
  constructor(
    @InjectRepository(OrderRefundObligation)
    private readonly obligations: Repository<OrderRefundObligation>,
    private readonly orderRepo: OrderRepository,
    private readonly usersService: UsersService,
  ) {}

  async list(
    filter: PaginationInput & { status?: RefundObligationStatus },
  ) {
    const [rows, total] = await this.obligations.findAndCount({
      where: filter.status ? { status: filter.status } : {},
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (filter.page - 1) * filter.pageSize,
      take: filter.pageSize,
    });
    const views = await this.enrich(rows);
    return {
      message: 'Refund obligations retrieved successfully',
      data: toPaginatedData(views, total, {
        page: filter.page,
        pageSize: filter.pageSize,
      }),
    };
  }

  async getById(id: string) {
    const row = await this.obligations.findOne({ where: { id } });
    if (!row) throw new OrderNotFoundException();
    const [view] = await this.enrich([row]);
    return { message: 'Refund obligation retrieved successfully', data: view };
  }

  private async enrich(rows: OrderRefundObligation[]) {
    const orders = await this.orderRepo.findByIds([
      ...new Set(rows.map((r) => r.orderId)),
    ]);
    const orderById = new Map(orders.map((o) => [o.id, o]));
    const buyers = await this.usersService.findByIds([
      ...new Set(orders.map((o) => o.buyerId)),
    ]);
    const buyerById = new Map(buyers.map((u) => [u.id, u]));
    return rows.map((r) => {
      const order = orderById.get(r.orderId);
      return {
        id: r.id,
        orderId: r.orderId,
        orderCode: order?.code ?? null,
        orderStatus: order?.status ?? null,
        shopId: order?.shopId ?? null,
        buyerId: order?.buyerId ?? null,
        buyerName: order ? (buyerById.get(order.buyerId)?.fullName ?? null) : null,
        amount: r.amount,
        currency: r.currency,
        reason: r.reason,
        createdBy: r.createdBy,
        status: r.status,
        createdAt: r.createdAt,
      };
    });
  }
}
