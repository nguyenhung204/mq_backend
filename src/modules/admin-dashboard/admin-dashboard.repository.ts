import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FinanceConfigStatus } from '../../common/constants/finance-config-status';
import { OrderStatus } from '../../common/constants/order-status';
import { PayoutStatus } from '../../common/constants/payout-status';
import { ProductStatus } from '../../common/constants/product-status';
import { PromotionStatus } from '../../common/constants/promotion-status';
import { RmaStatus } from '../../common/constants/rma-status';
import { SettlementStatus } from '../../common/constants/settlement-status';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserStatus } from '../../common/constants/user-status';
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { FinanceConfig } from '../finance/entities/finance-config.entity';
import { SellerPayout } from '../finance/entities/seller-payout.entity';
import { Promotion } from '../marketing/entities/promotion.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { SellerSettlement } from '../orders/entities/seller-settlement.entity';
import { Product } from '../products/entities/product.entity';
import { Shop } from '../shops/entities/shop.entity';
import {
  DsarRequest,
  DsarRequestStatus,
} from '../users/entities/dsar-request.entity';
import { User } from '../users/entities/user.entity';
import { PayoutRequest } from '../wallet/entities/payout-request.entity';

const ORDER_INBOX_STATUSES = [
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
] as const;

@Injectable()
export class AdminDashboardRepository {
  constructor(
    @InjectRepository(Shop)
    private readonly shops: Repository<Shop>,
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(RmaRequest)
    private readonly rma: Repository<RmaRequest>,
    @InjectRepository(SellerSettlement)
    private readonly settlements: Repository<SellerSettlement>,
    @InjectRepository(SellerPayout)
    private readonly sellerPayouts: Repository<SellerPayout>,
    @InjectRepository(PayoutRequest)
    private readonly walletPayouts: Repository<PayoutRequest>,
    @InjectRepository(Promotion)
    private readonly promotions: Repository<Promotion>,
    @InjectRepository(DsarRequest)
    private readonly dsar: Repository<DsarRequest>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(FinanceConfig)
    private readonly financeConfigs: Repository<FinanceConfig>,
  ) {}

  countShopsPending(): Promise<number> {
    return this.shops.count({ where: { status: ShopStatus.PENDING } });
  }

  countProductsPending(): Promise<number> {
    return this.products.count({ where: { status: ProductStatus.PENDING } });
  }

  countOrdersInbox(): Promise<number> {
    return this.orders
      .createQueryBuilder('o')
      .where('o.status IN (:...statuses)', {
        statuses: [...ORDER_INBOX_STATUSES],
      })
      .getCount();
  }

  countRmaPending(): Promise<number> {
    return this.rma.count({ where: { status: RmaStatus.PENDING } });
  }

  async countSettlementsPendingReconcile(): Promise<{
    count: number;
    amountUsd: string;
  }> {
    const row = await this.settlements
      .createQueryBuilder('s')
      .select('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(s.amount::numeric), 0)', 'amountUsd')
      .where('s.status = :status', {
        status: SettlementStatus.PENDING_RECONCILE,
      })
      .getRawOne<{ count: string; amountUsd: string }>();
    return {
      count: Number(row?.count ?? 0),
      amountUsd: Number(row?.amountUsd ?? 0).toFixed(2),
    };
  }

  countSellerPayoutsPending(): Promise<number> {
    return this.sellerPayouts.count({ where: { status: PayoutStatus.PENDING } });
  }

  async countWalletPayoutsPending(): Promise<{
    count: number;
    amountUsd: string;
  }> {
    const row = await this.walletPayouts
      .createQueryBuilder('p')
      .select('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(p.amount::numeric), 0)', 'amountUsd')
      .where('p.status = :status', { status: PayoutRequestStatus.PENDING })
      .getRawOne<{ count: string; amountUsd: string }>();
    return {
      count: Number(row?.count ?? 0),
      amountUsd: Number(row?.amountUsd ?? 0).toFixed(2),
    };
  }

  countPromotionsPending(): Promise<number> {
    return this.promotions.count({ where: { status: PromotionStatus.PENDING } });
  }

  countDsarSubmitted(): Promise<number> {
    return this.dsar.count({ where: { status: DsarRequestStatus.SUBMITTED } });
  }

  countDsarApprovedAwaitingExecute(): Promise<number> {
    return this.dsar.count({ where: { status: DsarRequestStatus.APPROVED } });
  }

  countStaffPending(): Promise<number> {
    return this.users
      .createQueryBuilder('u')
      .where('u.status = :status', { status: UserStatus.PENDING })
      .andWhere('u.pending_roles IS NOT NULL')
      .getCount();
  }

  countFinanceConfigsPending(): Promise<number> {
    return this.financeConfigs.count({
      where: { status: FinanceConfigStatus.PENDING_APPROVAL },
    });
  }

  countOrdersSince(since: Date): Promise<number> {
    return this.orders
      .createQueryBuilder('o')
      .where('o.created_at >= :since', { since })
      .getCount();
  }

  async sumGmvDeliveredThisMonthUtc(): Promise<string> {
    const now = new Date();
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
    );
    const row = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal::numeric), 0)', 'gmv')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.created_at >= :start', { start })
      .getRawOne<{ gmv: string }>();
    return Number(row?.gmv ?? 0).toFixed(2);
  }

  countActiveShops(): Promise<number> {
    return this.shops.count({
      where: { status: ShopStatus.APPROVED, isSuspended: false },
    });
  }

  countSuspendedShops(): Promise<number> {
    return this.shops.count({ where: { isSuspended: true } });
  }

  countActiveProducts(): Promise<number> {
    return this.products.count({ where: { status: ProductStatus.ACTIVE } });
  }
}

export function startOfUtcDay(date: Date = new Date()): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
}

export function startOfUtcWeek(date: Date = new Date()): Date {
  const day = date.getUTCDay();
  const diff = day === 0 ? 6 : day - 1;
  const monday = new Date(date);
  monday.setUTCDate(date.getUTCDate() - diff);
  return startOfUtcDay(monday);
}
