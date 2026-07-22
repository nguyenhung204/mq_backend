import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ORDER_CURRENCY_USD } from '../../common/constants/order.constants';
import { SettlementStatus } from '../../common/constants/settlement-status';
import { SellerSettlement } from './entities/seller-settlement.entity';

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
      currency: data.currency ?? ORDER_CURRENCY_USD,
      status: SettlementStatus.PENDING_RECONCILE,
    });
    return repo.save(row);
  }

  async findByOrderId(orderId: string): Promise<SellerSettlement | null> {
    return this.orm.findOne({ where: { orderId } });
  }
}
