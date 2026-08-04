import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionType,
  REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
  REFERRAL_RATE_CAP,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import {
  ORDER_DELIVERED_EVENT,
  OrderDeliveredPayload,
} from '../../common/constants/order-events';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { resolveReferralRate } from './differential.engine';

/**
 * PNG flow-01: DELIVERED + order subtotal >= 2000 → credit direct upline (F1).
 * Referrer must have SELLER role (has an approved shop).
 * When the referred buyer's order is delivered and meets the subtotal gate,
 * the referrer (seller) earns referral commission.
 */
@Injectable()
export class ReferralCommissionListener {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    private readonly users: UsersService,
    private readonly commissions: CommissionLedgerService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
  ) {}

  @OnEvent(ORDER_DELIVERED_EVENT)
  async handle(payload: OrderDeliveredPayload): Promise<void> {
    try {
      await this.processReferral(payload);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.audit.error({
        action: 'commission.referral.credit',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason,
      });
      await this.notify.toPayoutStaff(
        'Referral commission failed',
        `Order ${payload.orderId}: ${reason}`,
        NotificationType.COMMISSION_JOB_FAILED,
        { orderId: payload.orderId },
      );
    }
  }

  private async processReferral(payload: OrderDeliveredPayload): Promise<void> {
    const order = await this.orders.findOne({ where: { id: payload.orderId } });
    if (!order) return;

    const base = Number(order.subtotal);
    if (!(base >= REFERRAL_MIN_ORDER_SUBTOTAL_TWD)) {
      return;
    }

    const buyer = await this.users.findById(order.buyerId);
    if (!buyer?.referrerId) return;

    const referrer = await this.users.findById(buyer.referrerId);
    if (!referrer) return;

    // Skip commission if referrer account has been deleted
    if (referrer.status === UserStatus.DELETED) return;

    // Referrer must be a SELLER (has a shop) to earn referral commission
    if (!referrer.roles?.includes(UserRole.SELLER)) {
      this.audit.info({
        action: 'commission.referral.skip',
        outcome: 'success',
        resourceType: 'order',
        resourceId: order.id,
        meta: {
          reason: 'referrer_not_seller',
          referrerId: referrer.id,
        },
      });
      return;
    }

    const rateTable = await this.rankConfig.getRateTable();
    const rate = resolveReferralRate(
      referrer.mlmRank,
      referrer.referralRateOverride,
      REFERRAL_RATE_CAP,
      rateTable,
    );
    const payout = Number((base * rate).toFixed(2));
    if (!(payout > 0)) return;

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
      meta: {
        minSubtotal: REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
        gate: 'order_subtotal',
        rateOverride: referrer.referralRateOverride,
        referrerMustBeSeller: false,
      },
    });
  }
}
