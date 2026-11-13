import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { PayoutStatus } from '../../../common/constants/payout-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import {
  PayoutNoSettlementsException,
  PayoutNotFoundException,
  PayoutNotPendingException,
} from '../../../common/errors/domain.exceptions';
import { SellerSettlement } from '../../orders/entities/seller-settlement.entity';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { SellerPayoutItem } from '../entities/seller-payout-item.entity';
import { SellerPayout } from '../entities/seller-payout.entity';

export interface CreatePayoutPersistInput {
  shopId: string;
  periodStart: Date;
  periodEnd: Date;
  grossRevenue: string;
  platformFee: string;
  shippingFee: string;
  netAmount: string;
  currency: string;
  createdByUserId: string;
  items: Array<{ settlementId: string; orderId: string; amount: string }>;
}

export interface ListPayoutsFilter extends PaginationInput {
  shopId?: string;
  status?: PayoutStatus;
}

@Injectable()
export class SellerPayoutRepository {
  constructor(
    @InjectRepository(SellerPayout)
    private readonly payouts: Repository<SellerPayout>,
    @InjectRepository(SellerPayoutItem)
    private readonly items: Repository<SellerPayoutItem>,
    private readonly dataSource: DataSource,
  ) {}

  async findById(id: string): Promise<SellerPayout | null> {
    return this.payouts.findOne({ where: { id } });
  }

  async listItems(payoutId: string): Promise<SellerPayoutItem[]> {
    return this.items.find({
      where: { payoutId },
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * Slip creation is ONE transaction: settlements are locked and re-checked as
   * PENDING_RECONCILE, the payout + items are inserted and the settlements are
   * flipped to INCLUDED_IN_PAYOUT together (no half-created slip).
   */
  async insertWithItems(data: CreatePayoutPersistInput): Promise<SellerPayout> {
    return this.dataSource.transaction(async (manager) => {
      const settlementIds = data.items.map((i) => i.settlementId);
      const settlementRepo = manager.getRepository(SellerSettlement);
      const locked = await settlementRepo.find({
        where: { id: In(settlementIds) },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        locked.length !== settlementIds.length ||
        locked.some((s) => s.status !== SettlementStatus.PENDING_RECONCILE)
      ) {
        throw new PayoutNoSettlementsException();
      }
      const payoutRepo = manager.getRepository(SellerPayout);
      const itemRepo = manager.getRepository(SellerPayoutItem);
      const payout = await payoutRepo.save(
        payoutRepo.create({
          shopId: data.shopId,
          periodStart: data.periodStart,
          periodEnd: data.periodEnd,
          grossRevenue: data.grossRevenue,
          platformFee: data.platformFee,
          shippingFee: data.shippingFee,
          netAmount: data.netAmount,
          currency: data.currency || ORDER_CURRENCY_TWD,
          status: PayoutStatus.PENDING,
          rejectionReason: null,
          createdByUserId: data.createdByUserId,
          approvedByUserId: null,
          completedAt: null,
          gatewayRef: null,
        }),
      );
      for (const item of data.items) {
        await itemRepo.save(
          itemRepo.create({
            payoutId: payout.id,
            settlementId: item.settlementId,
            orderId: item.orderId,
            amount: item.amount,
          }),
        );
      }
      await settlementRepo.update(
        { id: In(settlementIds) },
        { status: SettlementStatus.INCLUDED_IN_PAYOUT },
      );
      return payout;
    });
  }

  /**
   * Reject a PENDING slip atomically (M8): lock it, drop its payout items (the
   * unique index on settlement_id would otherwise block re-slipping) and put
   * only still-INCLUDED settlements back to PENDING_RECONCILE.
   */
  async rejectPending(
    payoutId: string,
    actorId: string,
    reason: string,
  ): Promise<{ payout: SellerPayout; settlementIds: string[] }> {
    return this.dataSource.transaction(async (manager) => {
      const payout = await this.lockPending(manager, payoutId);
      payout.status = PayoutStatus.REJECTED;
      payout.rejectionReason = reason;
      payout.approvedByUserId = actorId;
      const saved = await manager.getRepository(SellerPayout).save(payout);
      const itemRepo = manager.getRepository(SellerPayoutItem);
      const items = await itemRepo.find({ where: { payoutId } });
      const settlementIds = items.map((i) => i.settlementId);
      if (items.length) await itemRepo.delete({ payoutId });
      if (settlementIds.length) {
        await manager.getRepository(SellerSettlement).update(
          { id: In(settlementIds), status: SettlementStatus.INCLUDED_IN_PAYOUT },
          { status: SettlementStatus.PENDING_RECONCILE },
        );
      }
      return { payout: saved, settlementIds };
    });
  }

  /** Approve a PENDING slip atomically: payout COMPLETED + settlements PAID_OUT. */
  async approvePending(
    payoutId: string,
    actorId: string,
  ): Promise<SellerPayout> {
    return this.dataSource.transaction(async (manager) => {
      const payout = await this.lockPending(manager, payoutId);
      payout.status = PayoutStatus.COMPLETED;
      payout.approvedByUserId = actorId;
      payout.completedAt = new Date();
      payout.gatewayRef = null;
      payout.rejectionReason = null;
      const saved = await manager.getRepository(SellerPayout).save(payout);
      const items = await manager
        .getRepository(SellerPayoutItem)
        .find({ where: { payoutId } });
      if (items.length) {
        await manager.getRepository(SellerSettlement).update(
          {
            id: In(items.map((i) => i.settlementId)),
            status: SettlementStatus.INCLUDED_IN_PAYOUT,
          },
          { status: SettlementStatus.PAID_OUT },
        );
      }
      return saved;
    });
  }

  private async lockPending(
    manager: EntityManager,
    payoutId: string,
  ): Promise<SellerPayout> {
    const payout = await manager.getRepository(SellerPayout).findOne({
      where: { id: payoutId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!payout) throw new PayoutNotFoundException();
    if (payout.status !== PayoutStatus.PENDING) {
      throw new PayoutNotPendingException();
    }
    return payout;
  }

  async save(payout: SellerPayout): Promise<SellerPayout> {
    return this.payouts.save(payout);
  }

  async list(filter: ListPayoutsFilter): Promise<PaginatedResult<SellerPayout>> {
    const qb = this.payouts.createQueryBuilder('p');
    if (filter.shopId) {
      qb.andWhere('p.shopId = :shopId', { shopId: filter.shopId });
    }
    if (filter.status) {
      qb.andWhere('p.status = :status', { status: filter.status });
    }
    const { skip, take } = getSkipTake(filter);
    qb.orderBy('p.createdAt', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }
}
