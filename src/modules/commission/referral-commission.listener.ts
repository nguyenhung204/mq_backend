import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CommissionType } from '../../common/constants/commission.constants';
import {
  ORDER_DELIVERED_EVENT,
  OrderDeliveredPayload,
} from '../../common/constants/order-events';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { Variant } from '../inventory/entities/variant.entity';
import { OrderItem } from '../orders/entities/order-item.entity';
import { Order } from '../orders/entities/order.entity';
import { UsersService } from '../users/users.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { referralPercentForRank } from './differential.engine';

@Injectable()
export class ReferralCommissionListener {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(OrderItem)
    private readonly items: Repository<OrderItem>,
    @InjectRepository(Variant)
    private readonly variants: Repository<Variant>,
    private readonly users: UsersService,
    private readonly commissions: CommissionLedgerService,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent(ORDER_DELIVERED_EVENT)
  async handle(payload: OrderDeliveredPayload): Promise<void> {
    try {
      await this.processReferral(payload);
    } catch (err) {
      this.audit.error({
        action: 'commission.referral',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async processReferral(payload: OrderDeliveredPayload): Promise<void> {
    const order = await this.orders.findOne({ where: { id: payload.orderId } });
    if (!order) return;

    const items = await this.items.find({ where: { orderId: order.id } });
    if (items.length === 0) return;

    const variantIds = items.map((i) => i.variantId);
    const variants = await this.variants.find({
      where: { id: In(variantIds) },
    });
    const enrollment = variants.some((v) => v.isEnrollmentPackage);
    if (!enrollment) return;

    const buyer = await this.users.findById(order.buyerId);
    if (!buyer?.referrerId) return;

    const referrer = await this.users.findById(buyer.referrerId);
    if (!referrer) return;

    const rate = referralPercentForRank(referrer.mlmRank);
    const base = Number(order.subtotal);
    const payout = Number((base * rate).toFixed(2));

    await this.commissions.creditIdempotent({
      type: CommissionType.REFERRAL,
      beneficiaryUserId: referrer.id,
      beneficiaryRank: referrer.mlmRank,
      payoutAmount: payout,
      baseAmount: base,
      ratePercent: rate * 100,
      idempotencyKey: `REFERRAL:${order.id}`,
      sourceOrderId: order.id,
      sourceBuyerId: buyer.id,
      meta: { enrollment: true },
    });

    this.audit.info({
      action: 'commission.referral',
      outcome: 'success',
      resourceType: 'order',
      resourceId: order.id,
      meta: { referrerId: referrer.id, payout },
    });
  }
}
