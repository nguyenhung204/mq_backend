import { IsNull } from 'typeorm';
import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionType,
  COMMISSION_POLICY_VERSION,
  REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
  REFERRAL_RATE_CAP,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import {
  ORDER_SALES_ELIGIBLE_EVENT,
  OrderSalesEligiblePayload,
  SUB_ACCOUNT_REFERRAL_EVENT,
} from '../../common/constants/order-events';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { resolveReferralRate } from './differential.engine';
import { mulFloorMoney } from './money-alloc';

/**
 * PNG flow-01: sales-eligible + joining order + subtotal >= 2000 → credit direct upline (F1).
 * Referrer must have SELLER role. Repurchase orders do not earn referral (REF-001).
 * Sales-eligible = paid + delivered + RMA window passed + no active RMA.
 */
@Injectable()
export class ReferralCommissionListener {
  private readonly logger = new Logger(ReferralCommissionListener.name);

  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly users: UsersService,
    private readonly commissions: CommissionLedgerService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
    private readonly events: EventEmitter2,
  ) {}

  @OnEvent(ORDER_SALES_ELIGIBLE_EVENT)
  async handle(payload: OrderSalesEligiblePayload): Promise<void> {
    try {
      await this.processReferral(payload);
      await this.markChecked(payload.orderId);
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

  /**
   * BUG-002: the event fires only once. Eligible orders whose referral never finished (an error, or the server stopped)
   * are tried again every hour; creditIdempotent makes a second try harmless.
   */
  @Cron('37 * * * *')
  async retryMissed(limit = 200): Promise<void> {
    const missed: Array<{ id: string }> = await this.orders.query(
      `SELECT id FROM orders WHERE sales_eligible_at IS NOT NULL AND referral_checked_at IS NULL
        ORDER BY referral_retry_at NULLS FIRST, sales_eligible_at LIMIT $1`,
      [limit],
    );
    let failed = 0;
    for (const { id } of missed) {
      try {
        await this.processReferral({ orderId: id });
        await this.markChecked(id);
      } catch (err) {
        failed += 1;
        // to the back of the queue, so orders that always fail never keep the others waiting
        await this.orders.query(`UPDATE orders SET referral_retry_at = now() WHERE id = $1`, [id]);
        // staff were already told when the event failed: only record it
        this.audit.error({
          action: 'commission.referral.retry',
          outcome: 'failure',
          resourceType: 'order',
          resourceId: id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    // BUG-002: one line per run in the container log (not the audit table), so the server shows the retry really runs
    // every hour and what it found. Warn level: the server runs LOG_LEVEL=warn, which drops log/info lines
    this.logger.warn(`referral retry run: found=${missed.length} done=${missed.length - failed} failed=${failed}`);
  }

  private async markChecked(orderId: string): Promise<void> {
    await this.orders.query(`UPDATE orders SET referral_checked_at = now() WHERE id = $1`, [orderId]);
  }

  private async processReferral(
    payload: Pick<OrderSalesEligiblePayload, 'orderId'>,
  ): Promise<void> {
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

    if (referrer.status === UserStatus.DELETED) return;
    // C4: an unclaimed sub-account (nobody can log in to it) is never paid a REFERRAL
    if (referrer.status === UserStatus.PENDING_ACTIVATION) return;

    if (!referrer.roles?.includes(UserRole.SELLER)) {
      this.audit.info({
        action: 'commission.referral.skip',
        outcome: 'success',
        resourceType: 'order',
        resourceId: order.id,
        meta: {
          reason: 'referrer_not_seller',
          referrerId: referrer.id,
          referrerMustBeSeller: true,
        },
      });
      await this.notify.toUser(
        referrer.id,
        'Commission not credited',
        'Referral commission was skipped — referrer must be a seller (approved shop).',
        NotificationType.COMMISSION_REFERRAL_SKIPPED_NOT_SELLER,
        { orderId: order.id, referrerId: referrer.id },
      );
      return;
    }

    // Joining marker only after SELLER gate — avoid burning joining on ineligible referrer
    const isJoining = await this.ensureJoiningOrder(buyer, order);
    if (!isJoining) {
      this.audit.info({
        action: 'commission.referral.skip',
        outcome: 'success',
        resourceType: 'order',
        resourceId: order.id,
        meta: { reason: 'not_joining_order', joiningOrderId: buyer.joiningOrderId },
      });
      return;
    }

    const rateTable = await this.rankConfig.getRateTable();
    const rate = resolveReferralRate(
      referrer.mlmRank,
      null, // override ignored (CFG-EDGE-02)
      REFERRAL_RATE_CAP,
      rateTable,
    );
    // BUG-019: exact product floored to the cent (MQ-03 then cuts to whole TWD); rounding to the cent first could add 1 TWD
    const payout = mulFloorMoney(base, rate);
    if (!(payout > 0)) return;

    const selfDealing = Boolean(buyer.parentAccountId && buyer.parentAccountId === referrer.id);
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
        gate: 'joining_order',
        isJoining: true,
        joiningOrderId: order.id,
        referrerMustBeSeller: true,
        policyVersion: COMMISSION_POLICY_VERSION,
        // C4 (client Q3: pays like any referral, never blocked): a sub-account's order pays its OWN owner. Only a mark for
        // accounting and the admin warning (wash-trading flag SUB_ACCOUNT_REFERRAL); amount and rate are untouched.
        ...(selfDealing ? { selfDealing: true, selfDealingKind: 'SUB_ACCOUNT_OWNER' } : {}),
      },
    });
    // the admin warning (wash-trading flag) follows the credit: only a REFERRAL that was really paid is flagged
    if (selfDealing) {
      this.events.emit(SUB_ACCOUNT_REFERRAL_EVENT, {
        orderId: order.id,
        buyerId: buyer.id,
        shopId: order.shopId,
        subtotal: String(order.subtotal),
      });
    }

    // C1-1: an order refunded (fully or partly) before it became eligible has
    // nothing to reverse yet; reduce the fresh row to what is still owed. A failure
    // here is picked up by the hourly sweep, it never fails the credit.
    try {
      await this.commissions.reconcileRefundForOrder(order.id);
    } catch (err) {
      this.audit.error({
        action: 'commission.refund.reconcile',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: order.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Returns true if this order is (or becomes) the buyer's joining order. */
  private async ensureJoiningOrder(buyer: User, order: Order): Promise<boolean> {
    if (buyer.joiningOrderId) {
      return buyer.joiningOrderId === order.id;
    }
    if (order.isJoining) {
      if (!buyer.joiningOrderId) {
        buyer.joiningOrderId = order.id;
        // one column, only while still unset: never write the whole (possibly stale) user back
        await this.userRepo.update({ id: buyer.id, joiningOrderId: IsNull() }, { joiningOrderId: order.id });
      }
      return true;
    }

    return this.orders.manager.transaction(async (em) => {
      const lockedBuyer = await em.getRepository(User).findOne({
        where: { id: buyer.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedBuyer) return false;
      if (lockedBuyer.joiningOrderId) {
        return lockedBuyer.joiningOrderId === order.id;
      }
      await em.getRepository(User).update({ id: lockedBuyer.id }, { joiningOrderId: order.id });
      // ONLY is_joining: `order` was read before this transaction and a full save would write its old status back
      // over a newer one (a REFUNDED order reverted to DELIVERED)
      await em.getRepository(Order).update({ id: order.id }, { isJoining: true });
      order.isJoining = true;
      buyer.joiningOrderId = order.id;
      return true;
    });
  }
}
