import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { Order } from '../entities/order.entity';
import { SellerSettlement } from '../entities/seller-settlement.entity';

export interface ListSettlementsFilter extends PaginationInput {
  shopId?: string;
  status?: SettlementStatus;
}

export type SettlementListRow = SellerSettlement & {
  orderCode: string | null;
};

@Injectable()
export class SellerSettlementRepository {
  constructor(
    @InjectRepository(SellerSettlement)
    private readonly orm: Repository<SellerSettlement>,
  ) {}

  async insert(
    data: {
      shopId: string;
      orderId: string;
      amount: string;
      currency?: string;
    },
    manager?: EntityManager,
  ): Promise<SellerSettlement> {
    const repo = manager
      ? manager.getRepository(SellerSettlement)
      : this.orm;
    const row = repo.create({
      shopId: data.shopId,
      orderId: data.orderId,
      amount: data.amount,
      currency: data.currency ?? ORDER_CURRENCY_TWD,
      status: SettlementStatus.PENDING_RECONCILE,
    });
    return repo.save(row);
  }

  async findByOrderId(
    orderId: string,
    manager?: EntityManager,
  ): Promise<SellerSettlement | null> {
    const repo = manager
      ? manager.getRepository(SellerSettlement)
      : this.orm;
    return repo.findOne({ where: { orderId } });
  }

  async findPendingReconcileForShopInPeriod(
    shopId: string,
    periodStart: Date,
    periodEnd: Date,
  ): Promise<SellerSettlement[]> {
    return this.orm
      .createQueryBuilder('s')
      .where('s.shopId = :shopId', { shopId })
      .andWhere('s.status = :status', {
        status: SettlementStatus.PENDING_RECONCILE,
      })
      .andWhere('s.createdAt >= :periodStart', { periodStart })
      .andWhere('s.createdAt <= :periodEnd', { periodEnd })
      .orderBy('s.createdAt', 'ASC')
      .getMany();
  }

  async updateStatusByIds(
    ids: string[],
    status: SettlementStatus,
    manager?: EntityManager,
  ): Promise<void> {
    if (ids.length === 0) return;
    const repo = manager
      ? manager.getRepository(SellerSettlement)
      : this.orm;
    await repo.update({ id: In(ids) }, { status });
  }

  async list(
    filter: ListSettlementsFilter,
  ): Promise<PaginatedResult<SettlementListRow>> {
    const where: {
      shopId?: string;
      status?: SettlementStatus;
    } = {};
    if (filter.shopId) where.shopId = filter.shopId;
    if (filter.status) where.status = filter.status;

    const { skip, take } = getSkipTake(filter);
    const [rows, total] = await this.orm.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip,
      take,
    });

    const codeByOrderId = await this.loadOrderCodes(rows.map((r) => r.orderId));
    const items = rows.map((row) =>
      Object.assign(row, {
        orderCode: codeByOrderId.get(row.orderId) ?? null,
      }),
    );

    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  /** Sum amounts for the same shop/status filter (all pages). */
  async sumAmount(filter: {
    shopId?: string;
    status?: SettlementStatus;
  }): Promise<string> {
    const qb = this.orm
      .createQueryBuilder('s')
      .select('COALESCE(SUM(s.amount), 0)', 'total');

    if (filter.shopId) {
      qb.andWhere('s.shopId = :shopId', { shopId: filter.shopId });
    }
    if (filter.status) {
      qb.andWhere('s.status = :status', { status: filter.status });
    }

    const row = await qb.getRawOne<{ total: string }>();
    return row?.total ?? '0';
  }

  private async loadOrderCodes(
    orderIds: string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (orderIds.length === 0) return map;
    const orders = await this.orm.manager.find(Order, {
      where: { id: In(orderIds) },
      select: ['id', 'code'],
    });
    for (const order of orders) {
      map.set(order.id, order.code);
    }
    return map;
  }
}
