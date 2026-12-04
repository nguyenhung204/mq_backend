import { STALE_BILL_SINCE_SQL } from './stale-bill-clock';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { Order, OrderShippingAddress } from '../entities/order.entity';
import { PaymentMethod } from '../../../common/constants/payment-method';

export interface InsertOrderData {
  code: string;
  buyerId: string;
  shopId: string;
  /** C3a: required on purpose: an order is never written without its region. */
  regionCode: string;
  status: OrderStatus;
  subtotal: string;
  shippingFee: string;
  total: string;
  currency: string;
  displayCurrency?: string | null;
  fxRate?: string | null;
  fxAsOf?: Date | null;
  displayTotal?: string | null;
  paymentMethod: PaymentMethod;
  shippingAddress: OrderShippingAddress;
  note?: string | null;
  paidAt?: Date | null;
  /** MQ-01: set together for an order typed in by an admin. */
  manual?: { completedAt: Date; reason: string; createdBy: string };
}

export interface ListOrdersFilter extends PaginationInput {
  buyerId?: string;
  shopId?: string;
  status?: OrderStatus;
  paymentEscalated?: boolean;
  /** MQ-01: true = manual orders only, false = all the others. */
  manual?: boolean;
}

@Injectable()
export class OrderRepository {
  constructor(
    @InjectRepository(Order)
    private readonly orm: Repository<Order>,
  ) {}

  async findById(id: string): Promise<Order | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIds(ids: string[]): Promise<Order[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
  }

  async insert(data: InsertOrderData, manager?: EntityManager): Promise<Order> {
    const repo = manager ? manager.getRepository(Order) : this.orm;
    const order = repo.create({
      code: data.code,
      buyerId: data.buyerId,
      shopId: data.shopId,
      regionCode: data.regionCode,
      status: data.status,
      subtotal: data.subtotal,
      shippingFee: data.shippingFee,
      total: data.total,
      currency: data.currency,
      displayCurrency: data.displayCurrency ?? null,
      fxRate: data.fxRate ?? null,
      fxAsOf: data.fxAsOf ?? null,
      displayTotal: data.displayTotal ?? null,
      paymentMethod: data.paymentMethod,
      shippingAddress: data.shippingAddress,
      note: data.note ?? null,
      cancelReason: null,
      paidAt: data.paidAt ?? null,
      paymentProofUrl: null,
      paymentProofUploadedAt: null,
      paymentFirstProofAt: null,
      paymentProofPurgedAt: null,
      paymentRejectedReason: null,
      paymentRejectCount: 0,
      paymentDisputeReason: null,
      paymentProofHistory: [],
      paymentEscalatedAt: null,
      fulfillmentEscalatedAt: null,
      deliveredAt: null,
      manualCompletedAt: data.manual?.completedAt ?? null,
      manualRecordedAt: null,
      manualReason: data.manual?.reason ?? null,
      manualCreatedBy: data.manual?.createdBy ?? null,
    });
    return repo.save(order);
  }

  async save(order: Order, manager?: EntityManager): Promise<Order> {
    return manager ? manager.save(Order, order) : this.orm.save(order);
  }

  async list(filter: ListOrdersFilter): Promise<PaginatedResult<Order>> {
    const qb = this.orm.createQueryBuilder('o');

    if (filter.buyerId) {
      qb.andWhere('o.buyerId = :buyerId', { buyerId: filter.buyerId });
    }
    if (filter.shopId) {
      qb.andWhere('o.shopId = :shopId', { shopId: filter.shopId });
    }
    if (filter.status) {
      qb.andWhere('o.status = :status', { status: filter.status });
    }
    if (filter.paymentEscalated === true) {
      qb.andWhere('o.paymentEscalatedAt IS NOT NULL');
    }

    if (filter.manual !== undefined) {
      qb.andWhere(`o.manualCompletedAt IS ${filter.manual ? 'NOT NULL' : 'NULL'}`);
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('o.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  /**
   * Legacy helper — all PENDING older than `before`.
   * Prefer findUnpaidNoBillExpired for OFF_PLATFORM anti-scam cancel.
   */
  async findExpiredPending(before: Date, limit = 100): Promise<Order[]> {
    return this.orm.find({
      where: {
        status: OrderStatus.PENDING,
        createdAt: LessThan(before),
      },
      order: { createdAt: 'ASC' },
      take: limit,
    });
  }

  /**
   * PENDING that never had a bill: no live URL, no first-proof stamp, not retention-purged.
   * createdAt <= `before` (elapsed 72h cutoff).
   */
  async findUnpaidNoBillExpired(before: Date, limit = 100): Promise<Order[]> {
    return this.orm.find({
      where: {
        status: OrderStatus.PENDING,
        paymentProofUrl: IsNull(),
        paymentFirstProofAt: IsNull(),
        paymentProofPurgedAt: IsNull(),
        // MQ-01: a manual order needs no bill, so it never expires
        manualCompletedAt: IsNull(),
        createdAt: LessThanOrEqual(before),
      },
      order: { createdAt: 'ASC' },
      take: limit,
    });
  }

  /**
   * R5: PENDING orders whose bill is waiting for the seller: a live bill, a bill clock
   * (see stale-bill-clock.ts) at or before `firstProofBefore`, not retention-purged, and no seller rejection
   * on record (a rejected bill is back with the buyer, not unhandled). Keyset-paged by id.
   */
  async findStaleBillCandidates(opts: {
    firstProofBefore: Date;
    afterId?: string | null;
    limit?: number;
  }): Promise<Order[]> {
    const qb = this.orm
      .createQueryBuilder('o')
      .where('o.status = :status', { status: OrderStatus.PENDING })
      .andWhere('o.paymentProofUrl IS NOT NULL')
      .andWhere(`${STALE_BILL_SINCE_SQL} IS NOT NULL`)
      .andWhere(`${STALE_BILL_SINCE_SQL} <= :before`, { before: opts.firstProofBefore })
      .andWhere('o.paymentProofPurgedAt IS NULL')
      .andWhere('o.paymentRejectedReason IS NULL')
      .andWhere('o.manualCompletedAt IS NULL');
    if (opts.afterId) qb.andWhere('o.id > :afterId', { afterId: opts.afterId });
    return qb.orderBy('o.id', 'ASC').take(opts.limit ?? 100).getMany();
  }

  /**
   * R5: claim the reminder of `today` (Asia/Taipei date) for one order. True only for the
   * caller that moved the stamp forward, so two instances / two runs cannot both send.
   */
  async claimStaleBillReminder(orderId: string, today: string): Promise<boolean> {
    const res = await this.orm
      .createQueryBuilder()
      .update(Order)
      .set({ staleBillRemindedOn: today })
      .where('id = :id', { id: orderId })
      .andWhere('status = :status', { status: OrderStatus.PENDING })
      .andWhere('(stale_bill_reminded_on IS NULL OR stale_bill_reminded_on < :today)', { today })
      .execute();
    return (res.affected ?? 0) > 0;
  }

  /**
   * Undo a claim of `today` after the reminder could not be sent, so the next run can try
   * again. Only touches the row while it still carries exactly today's claim.
   */
  async releaseStaleBillReminder(orderId: string, today: string, previous: string | null): Promise<void> {
    await this.orm
      .createQueryBuilder()
      .update(Order)
      .set({ staleBillRemindedOn: previous })
      .where('id = :id', { id: orderId })
      .andWhere('stale_bill_reminded_on = :today', { today })
      .execute();
  }

  /**
   * PENDING with first proof before `uploadedBefore` and not yet escalated.
   * Clock is `paymentFirstProofAt` so re-uploads cannot stall SLA.
   */
  async findStaleProofPendingReview(
    uploadedBefore: Date,
    limit = 100,
  ): Promise<Order[]> {
    return this.orm.find({
      where: {
        status: OrderStatus.PENDING,
        paymentProofUrl: Not(IsNull()),
        paymentFirstProofAt: LessThan(uploadedBefore),
        paymentEscalatedAt: IsNull(),
        manualCompletedAt: IsNull(),
      },
      order: { paymentFirstProofAt: 'ASC' },
      take: limit,
    });
  }
}
