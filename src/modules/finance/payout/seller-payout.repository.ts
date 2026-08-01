import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { PayoutStatus } from '../../../common/constants/payout-status';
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

  async insertWithItems(data: CreatePayoutPersistInput): Promise<SellerPayout> {
    return this.dataSource.transaction(async (manager) => {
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
      return payout;
    });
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
