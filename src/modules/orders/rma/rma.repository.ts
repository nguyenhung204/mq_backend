import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, LessThan, Repository } from 'typeorm';
import {
  ACTIVE_RMA_STATUSES,
  RmaStatus,
} from '../../../common/constants/rma-status';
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
  escalated?: boolean;
}

@Injectable()
export class RmaRepository {
  constructor(
    @InjectRepository(RmaRequest)
    private readonly orm: Repository<RmaRequest>,
  ) {}

  async findById(id: string): Promise<RmaRequest | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIds(ids: string[]): Promise<RmaRequest[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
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

  /**
   * R3: cents already refunded to the buyer of this order by COMPLETED RMAs
   * (other than `excludeRmaId`). Closed / rejected RMAs refunded nothing.
   */
  async sumCompletedRefundCents(
    orderId: string,
    excludeRmaId: string,
    manager?: EntityManager,
  ): Promise<number> {
    const repo = manager ? manager.getRepository(RmaRequest) : this.orm;
    const row = await repo
      .createQueryBuilder('r')
      .select('COALESCE(SUM(ROUND(r.refund_amount * 100)), 0)', 'cents')
      .where('r.order_id = :orderId', { orderId })
      .andWhere('r.status = :status', { status: RmaStatus.COMPLETED })
      .andWhere('r.id <> :excludeRmaId', { excludeRmaId })
      .getRawOne<{ cents: string }>();
    return Number(row?.cents ?? 0);
  }

  async findLatestByOrderId(orderId: string): Promise<RmaRequest | null> {
    return this.orm.findOne({
      where: { orderId },
      order: { createdAt: 'DESC' },
    });
  }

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
    const now = new Date();
    const row = repo.create({
      orderId: data.orderId,
      buyerId: data.buyerId,
      shopId: data.shopId,
      status: RmaStatus.REQUESTED,
      reason: data.reason,
      evidenceUrls: [],
      evidencePurgedCount: 0,
      bankInfo: data.bankInfo,
      reviewerId: null,
      reviewNote: null,
      decidedAt: null,
      returnTrackingCode: null,
      returnCarrier: null,
      returnShippedAt: null,
      returnReceivedAt: null,
      inspectionNote: null,
      disputeReason: null,
      disputedAt: null,
      statusChangedAt: now,
      escalatedAt: null,
      refundProofUrl: null,
      refundProofUploadedAt: null,
      refundProofPurgedAt: null,
      goodsReturnTrackingCode: null,
      goodsReturnCarrier: null,
      goodsReturnShippedAt: null,
      goodsReturnConfirmedAt: null,
      goodsReturnIssueNote: null,
      goodsReturnIssueAt: null,
    });
    return repo.save(row);
  }

  /**
   * Targeted atomic update: ONLY the given columns change, and only while the row is still in one of
   * `statuses` (and, when asked, not escalated yet). Used where a long-lived loaded entity must not be saved
   * whole (a full save would write its stale `status` back over a newer one). Returns the rows changed.
   */
  async patchIf(
    id: string,
    statuses: RmaStatus[],
    patch: Partial<RmaRequest>,
    opts: { notEscalated?: boolean } = {},
  ): Promise<number> {
    const qb = this.orm
      .createQueryBuilder()
      .update(RmaRequest)
      .set(patch as never)
      .where('id = :id', { id })
      .andWhere('status IN (:...statuses)', { statuses });
    if (opts.notEscalated) qb.andWhere('escalated_at IS NULL');
    const res = await qb.execute();
    return res.affected ?? 0;
  }

  /**
   * Re-reads the RMA UNDER LOCK, lets `mutate` change only proof / evidence fields on the fresh row, and writes
   * just those columns (never `status`). Returns null when the row is missing or not in one of `statuses`
   * (when given). This is the lost-update-safe way to change the evidence list or the refund proof of an RMA
   * after slow work (uploads, storage deletes) that was done on an entity read earlier.
   */
  async mutateProofFields(
    id: string,
    mutate: (fresh: RmaRequest) => Partial<
      Pick<
        RmaRequest,
        | 'evidenceUrls'
        | 'evidencePurgedCount'
        | 'refundProofUrl'
        | 'refundProofUploadedAt'
        | 'refundProofPurgedAt'
      >
    > | null,
    statuses?: RmaStatus[],
  ): Promise<RmaRequest | null> {
    return this.orm.manager.transaction(async (m) => {
      const fresh = await m.findOne(RmaRequest, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!fresh) return null;
      if (statuses && !statuses.includes(fresh.status)) return null;
      const patch = mutate(fresh);
      if (patch && Object.keys(patch).length) {
        await m.update(RmaRequest, { id }, patch as never);
        Object.assign(fresh, patch);
      }
      return fresh;
    });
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
    if (filter.escalated === true) {
      qb.andWhere('r.escalatedAt IS NOT NULL');
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('r.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  /** Stale RMAs for SLA: status in list, not yet escalated, clock before cutoff. */
  async findStaleForSla(input: {
    statuses: RmaStatus[];
    before: Date;
    useReturnShippedAt?: boolean;
    limit: number;
  }): Promise<RmaRequest[]> {
    const qb = this.orm
      .createQueryBuilder('r')
      .where('r.status IN (:...statuses)', { statuses: input.statuses })
      .andWhere('r.escalatedAt IS NULL')
      .orderBy('r.statusChangedAt', 'ASC')
      .take(input.limit);

    if (input.useReturnShippedAt) {
      qb.andWhere('r.returnShippedAt IS NOT NULL');
      qb.andWhere('r.returnShippedAt < :before', { before: input.before });
    } else {
      qb.andWhere('r.statusChangedAt < :before', { before: input.before });
    }

    return qb.getMany();
  }

  /** RETURN_REJECTED past dispute window → auto CLOSE candidates. */
  async findReturnRejectedPastDisputeWindow(
    before: Date,
    limit: number,
  ): Promise<RmaRequest[]> {
    // Include already-escalated rows so a failed close after escalate can retry.
    return this.orm.find({
      where: {
        status: RmaStatus.RETURN_REJECTED,
        statusChangedAt: LessThan(before),
      },
      order: { statusChangedAt: 'ASC' },
      take: limit,
    });
  }
}
