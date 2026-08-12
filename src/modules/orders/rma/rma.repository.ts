import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { RmaStatus } from '../../../common/constants/rma-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { RmaBankInfo, RmaRequest } from '../entities/rma-request.entity';

export interface InsertRmaData {
  orderId: string;
  buyerId: string;
  shopId: string;
  reason: string;
  bankInfo: RmaBankInfo;
}

export interface ListRmaFilter extends PaginationInput {
  status?: RmaStatus;
  shopId?: string;
  buyerId?: string;
}

const ACTIVE_RMA_STATUSES: RmaStatus[] = [
  RmaStatus.PENDING,
  RmaStatus.REQUESTED,
  RmaStatus.APPROVED,
  RmaStatus.RETURN_SHIPPED,
  RmaStatus.RETURN_RECEIVED,
  RmaStatus.REFUND_PENDING,
  RmaStatus.REFUND_SENT,
  RmaStatus.CLOSED,
  RmaStatus.COMPLETED,
];

@Injectable()
export class RmaRepository {
  constructor(
    @InjectRepository(RmaRequest)
    private readonly orm: Repository<RmaRequest>,
  ) {}

  async findById(id: string): Promise<RmaRequest | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findActiveByOrderId(
    orderId: string,
    manager?: EntityManager,
  ): Promise<RmaRequest | null> {
    const repo = manager ? manager.getRepository(RmaRequest) : this.orm;
    return repo.findOne({
      where: {
        orderId,
        status: In(ACTIVE_RMA_STATUSES),
      },
      order: { createdAt: 'DESC' },
    });
  }

  /** Latest RMA for an order (any status) — for OrderView detail. */
  async findLatestByOrderId(orderId: string): Promise<RmaRequest | null> {
    return this.orm.findOne({
      where: { orderId },
      order: { createdAt: 'DESC' },
    });
  }

  /** Latest RMA per order id (any status) — for list badges. */
  async findLatestByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, RmaRequest>> {
    const map = new Map<string, RmaRequest>();
    if (!orderIds.length) return map;
    const rows = await this.orm.find({
      where: { orderId: In(orderIds) },
      order: { createdAt: 'DESC' },
    });
    for (const row of rows) {
      if (!map.has(row.orderId)) map.set(row.orderId, row);
    }
    return map;
  }

  async insert(
    data: InsertRmaData,
    manager?: EntityManager,
  ): Promise<RmaRequest> {
    const repo = manager ? manager.getRepository(RmaRequest) : this.orm;
    const row = repo.create({
      orderId: data.orderId,
      buyerId: data.buyerId,
      shopId: data.shopId,
      status: RmaStatus.PENDING,
      reason: data.reason,
      evidenceUrls: [],
      bankInfo: data.bankInfo,
      reviewerId: null,
      reviewNote: null,
      decidedAt: null,
    });
    return repo.save(row);
  }

  async save(rma: RmaRequest, manager?: EntityManager): Promise<RmaRequest> {
    return manager ? manager.save(RmaRequest, rma) : this.orm.save(rma);
  }

  async list(filter: ListRmaFilter): Promise<PaginatedResult<RmaRequest>> {
    const qb = this.orm.createQueryBuilder('r');

    if (filter.status) {
      qb.andWhere('r.status = :status', { status: filter.status });
    }
    if (filter.shopId) {
      qb.andWhere('r.shopId = :shopId', { shopId: filter.shopId });
    }
    if (filter.buyerId) {
      qb.andWhere('r.buyerId = :buyerId', { buyerId: filter.buyerId });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('r.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }
}
