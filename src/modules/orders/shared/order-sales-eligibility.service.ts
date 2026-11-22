import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource, IsNull, LessThanOrEqual } from 'typeorm';
import { RMA_WINDOW_DAYS } from '../../../common/constants/order.constants';
import {
  ORDER_RANK_QUALIFY_EVENT,
  ORDER_SALES_ELIGIBLE_EVENT,
  OrderSalesEligiblePayload,
} from '../../../common/constants/order-events';
import { OrderStatus } from '../../../common/constants/order-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { getRankQualifyOrderStatus } from '../../../common/constants/mlm-rank-promotion.constants';
import { Order } from '../entities/order.entity';
import { OrderRepository } from '../shared/order.repository';
import { RmaRepository } from '../rma/rma.repository';
import { SellerSettlementRepository } from '../settlements/seller-settlement.repository';

@Injectable()
export class OrderSalesEligibilityService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly rmaRepo: RmaRepository,
    private readonly settlementRepo: SellerSettlementRepository,
    private readonly events: EventEmitter2,
    private readonly audit: AuditLogger,
  ) {}

  /** Return window end = deliveredAt + RMA_WINDOW_DAYS (UTC calendar days). */
  rmaWindowEndsAt(deliveredAt: Date): Date {
    const end = new Date(deliveredAt);
    end.setUTCDate(end.getUTCDate() + RMA_WINDOW_DAYS);
    return end;
  }

  isEligibleCandidate(
    order: Order,
    hasActiveRma: boolean,
    now: Date = new Date(),
  ): boolean {
    if (order.status !== OrderStatus.DELIVERED) return false;
    if (!order.paidAt || !order.deliveredAt) return false;
    if (order.salesEligibleAt) return false;
    if (hasActiveRma) return false;
    return now >= this.rmaWindowEndsAt(order.deliveredAt);
  }

  /**
   * Idempotent: set salesEligibleAt, insert settlement if missing, emit events.
   * Returns true when newly marked eligible this call.
   */
  async markEligibleIfReady(orderId: string): Promise<boolean> {
    const existing = await this.orderRepo.findById(orderId);
    if (!existing) return false;
    if (existing.salesEligibleAt) return false;

    const activeRma = await this.rmaRepo.findActiveByOrderId(orderId);
    if (!this.isEligibleCandidate(existing, Boolean(activeRma))) {
      return false;
    }

    const eligibleAt =
      existing.deliveredAt != null
        ? this.rmaWindowEndsAt(existing.deliveredAt)
        : new Date();

    const saved = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked || locked.salesEligibleAt) return null;
      if (locked.status !== OrderStatus.DELIVERED) return null;

      const stillActive = await this.rmaRepo.findActiveByOrderId(
        orderId,
        manager,
      );
      if (stillActive) return null;
      if (!locked.deliveredAt || !locked.paidAt) return null;
      if (new Date() < this.rmaWindowEndsAt(locked.deliveredAt)) return null;

      locked.salesEligibleAt = eligibleAt;
      const orderSaved = await this.orderRepo.save(locked, manager);

      const settlement = await this.settlementRepo.findByOrderId(
        orderId,
        manager,
      );
      if (!settlement) {
        await this.settlementRepo.insert(
          {
            shopId: orderSaved.shopId,
            orderId: orderSaved.id,
            amount: orderSaved.subtotal,
            currency: orderSaved.currency,
          },
          manager,
        );
      }

      return orderSaved;
    });

    if (!saved) return false;

    const payload: OrderSalesEligiblePayload = {
      orderId: saved.id,
      buyerId: saved.buyerId,
      shopId: saved.shopId,
      subtotal: saved.subtotal,
    };

    try {
      this.events.emit(ORDER_SALES_ELIGIBLE_EVENT, payload);
    } catch (err) {
      this.audit.error({
        action: 'order.sales_eligible.emit',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: saved.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    // Rank PV uses same sales-eligible gate (plan).
    if (saved.status === getRankQualifyOrderStatus()) {
      try {
        this.events.emit(ORDER_RANK_QUALIFY_EVENT, {
          orderId: saved.id,
          buyerId: saved.buyerId,
          status: saved.status,
        });
      } catch (err) {
        this.audit.error({
          action: 'order.rank_qualify.emit',
          outcome: 'failure',
          resourceType: 'order',
          resourceId: saved.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.audit.info({
      action: 'order.sales_eligible',
      outcome: 'success',
      resourceType: 'order',
      resourceId: saved.id,
      meta: { salesEligibleAt: saved.salesEligibleAt },
    });

    return true;
  }

  /**
   * On full refund: clear salesEligibleAt; void PENDING_RECONCILE settlement.
   * Included/paid-out settlements stay (Acc handles manually) — audit only.
   */
  async clearOnRefund(
    orderId: string,
    manager?: import('typeorm').EntityManager,
  ): Promise<void> {
    const order = manager
      ? await manager.findOne(Order, { where: { id: orderId } })
      : await this.orderRepo.findById(orderId);
    if (!order) return;

    if (order.salesEligibleAt) {
      // C1-1: remember the period the order was counted in (TEAM / GLOBAL reversal)
      order.salesEligibleBeforeRefundAt = order.salesEligibleAt;
      order.salesEligibleAt = null;
      await this.orderRepo.save(order, manager);
    }

    const settlement = await this.settlementRepo.findByOrderId(
      orderId,
      manager,
    );
    if (!settlement) return;

    if (settlement.status === SettlementStatus.PENDING_RECONCILE) {
      await this.settlementRepo.updateStatusByIds(
        [settlement.id],
        SettlementStatus.VOIDED,
        manager,
      );
      this.audit.info({
        action: 'settlement.void_on_refund',
        outcome: 'success',
        resourceType: 'seller_settlement',
        resourceId: settlement.id,
        meta: { orderId },
      });
      return;
    }

    if (
      settlement.status === SettlementStatus.INCLUDED_IN_PAYOUT ||
      settlement.status === SettlementStatus.PAID_OUT
    ) {
      this.audit.info({
        action: 'settlement.refund_after_payout',
        outcome: 'success',
        resourceType: 'seller_settlement',
        resourceId: settlement.id,
        meta: {
          orderId,
          status: settlement.status,
          note: 'Manual Acc review — settlement already in payout',
        },
      });
    }
  }

  /** Scan delivered orders past RMA window; mark eligible. Returns count newly marked. */
  async processDue(limit = 100): Promise<number> {
    const cutoff = new Date();
    cutoff.setUTCDate(cutoff.getUTCDate() - RMA_WINDOW_DAYS);

    const candidates = await this.dataSource.getRepository(Order).find({
      where: {
        status: OrderStatus.DELIVERED,
        salesEligibleAt: IsNull(),
        deliveredAt: LessThanOrEqual(cutoff),
      },
      order: { deliveredAt: 'ASC' },
      take: limit,
    });

    let marked = 0;
    for (const order of candidates) {
      const ok = await this.markEligibleIfReady(order.id);
      if (ok) marked += 1;
    }
    return marked;
  }
}
