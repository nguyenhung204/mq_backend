import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  ORDER_SALES_ELIGIBLE_EVENT,
  OrderSalesEligiblePayload,
} from '../../../common/constants/order-events';
import { PaginationInput, toPaginatedData } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { MlmClosure } from '../../mlm/entities/mlm-closure.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { Shop } from '../../shops/entities/shop.entity';
import { PayoutRequest } from '../../wallet/entities/payout-request.entity';
import {
  WashTradingFlag,
  WashTradingRule,
} from './wash-trading-flag.entity';

const UPLINE_MAX_DEPTH = 20;
const MAX_MATCHES = 10;
const MIN_ACCOUNT_LENGTH = 6;

type Party = 'SELLER' | 'SELLER_UPLINE' | 'BUYER_UPLINE';

/** Comparison key for a bank account number; never stored or logged. */
export function accountFingerprint(accountNumber: string | null | undefined): string | null {
  const norm = (accountNumber ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (norm.length < MIN_ACCOUNT_LENGTH) return null;
  return createHash('sha256').update(`mq-wash-trading:${norm}`).digest('hex');
}

/**
 * N3 (flags only): runs when an order becomes sales-eligible, i.e. right before
 * commissions flow. Failures are logged and swallowed: it must never touch the
 * commission path or who gets paid.
 */
@Injectable()
export class WashTradingFlagService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent(ORDER_SALES_ELIGIBLE_EVENT)
  async handle(payload: OrderSalesEligiblePayload): Promise<void> {
    try {
      await this.check(payload);
    } catch (err) {
      this.audit.error({
        action: 'commission.wash_trading.check_failed',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async check(payload: OrderSalesEligiblePayload): Promise<WashTradingFlag[]> {
    const m = this.dataSource.manager;
    const shop = await m.getRepository(Shop).findOne({ where: { id: payload.shopId } });
    if (!shop || shop.ownerId === payload.buyerId) return [];
    const sellerId = shop.ownerId;
    const raised: WashTradingFlag[] = [];

    // (a) referral lineage links buyer and seller
    const link = await this.referralLink(m, sellerId, payload.buyerId);
    if (link) {
      const f = await this.raise(payload, sellerId, 'REFERRAL_CHAIN_LINK', link);
      if (f) raised.push(f);
    }

    // (b) buyer's payout account equals the seller's or an upline's
    const [sellerUpline, buyerUpline] = await Promise.all([
      this.uplineIds(m, sellerId),
      this.uplineIds(m, payload.buyerId),
    ]);
    const parties = new Map<string, Party>();
    for (const id of buyerUpline) parties.set(id, 'BUYER_UPLINE');
    for (const id of sellerUpline) parties.set(id, 'SELLER_UPLINE');
    parties.set(sellerId, 'SELLER');
    parties.delete(payload.buyerId);

    const buyerKeys = await this.accountKeys(m, [payload.buyerId], true);
    if (buyerKeys.size > 0 && parties.size > 0) {
      const partyKeys = await this.accountKeys(m, [...parties.keys()]);
      const matches: Array<{ userId: string; party: Party; source: string }> = [];
      for (const [fingerprint, owners] of partyKeys) {
        if (!buyerKeys.has(fingerprint)) continue;
        for (const o of owners) {
          if (matches.length < MAX_MATCHES) {
            matches.push({ userId: o.userId, party: parties.get(o.userId)!, source: o.source });
          }
        }
      }
      if (matches.length > 0) {
        const f = await this.raise(payload, sellerId, 'SHARED_BANK_ACCOUNT', { matches });
        if (f) raised.push(f);
      }
    }
    return raised;
  }

  async list(filter: PaginationInput & { rule?: WashTradingRule }) {
    const [items, total] = await this.dataSource.getRepository(WashTradingFlag).findAndCount({
      where: filter.rule ? { rule: filter.rule } : {},
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (filter.page - 1) * filter.pageSize,
      take: filter.pageSize,
    });
    return {
      message: 'Wash-trading flags retrieved successfully',
      data: toPaginatedData(items, total, { page: filter.page, pageSize: filter.pageSize }),
    };
  }

  private async referralLink(
    m: EntityManager,
    sellerId: string,
    buyerId: string,
  ): Promise<Record<string, unknown> | null> {
    const repo = m.getRepository(MlmClosure);
    const sellerAbove = await repo.findOne({ where: { ancestorId: sellerId, descendantId: buyerId } });
    const buyerAbove = await repo.findOne({ where: { ancestorId: buyerId, descendantId: sellerId } });
    if (!sellerAbove && !buyerAbove) return null;
    return {
      ...(sellerAbove ? { sellerIsUplineOfBuyer: true, depth: sellerAbove.depth } : {}),
      ...(buyerAbove ? { buyerIsUplineOfSeller: true, depthReverse: buyerAbove.depth } : {}),
    };
  }

  private async uplineIds(m: EntityManager, userId: string): Promise<string[]> {
    const rows = await m
      .getRepository(MlmClosure)
      .createQueryBuilder('c')
      .where('c.descendant_id = :userId', { userId })
      .andWhere('c.depth > 0')
      .andWhere('c.depth <= :maxDepth', { maxDepth: UPLINE_MAX_DEPTH })
      .getMany();
    return rows.map((r) => r.ancestorId);
  }

  /** fingerprint -> who holds it (payout requests and owned shops). */
  private async accountKeys(
    m: EntityManager,
    userIds: string[],
    includeRma = false,
  ): Promise<Map<string, Array<{ userId: string; source: string }>>> {
    const out = new Map<string, Array<{ userId: string; source: string }>>();
    const add = (fp: string | null, userId: string, source: string) => {
      if (!fp) return;
      const list = out.get(fp) ?? [];
      list.push({ userId, source });
      out.set(fp, list);
    };
    const payouts = await m
      .getRepository(PayoutRequest)
      .createQueryBuilder('p')
      .where('p.user_id IN (:...ids)', { ids: userIds })
      .getMany();
    for (const p of payouts) add(accountFingerprint(p.bankInfo?.accountNumber), p.userId, 'PAYOUT');
    const shops = await m
      .getRepository(Shop)
      .createQueryBuilder('s')
      .where('s.owner_id IN (:...ids)', { ids: userIds })
      .getMany();
    for (const s of shops) add(accountFingerprint(s.bankInfo?.accountNumber), s.ownerId, 'SHOP');
    if (includeRma) {
      // A plain buyer's bank account lives on their RMA refund details.
      const rmas = await m
        .getRepository(RmaRequest)
        .createQueryBuilder('r')
        .where('r.buyer_id IN (:...ids)', { ids: userIds })
        .getMany();
      for (const r of rmas) add(accountFingerprint(r.bankInfo?.accountNumber), r.buyerId, 'RMA');
    }
    return out;
  }

  /** Insert once per (order, rule); audit only when a new flag was recorded. */
  private async raise(
    payload: OrderSalesEligiblePayload,
    sellerId: string,
    rule: WashTradingRule,
    details: Record<string, unknown>,
  ): Promise<WashTradingFlag | null> {
    const result = await this.dataSource
      .createQueryBuilder()
      .insert()
      .into(WashTradingFlag)
      .values({
        orderId: payload.orderId,
        buyerId: payload.buyerId,
        shopId: payload.shopId,
        sellerId,
        rule,
        details: details as never,
      })
      .orIgnore()
      .returning('*')
      .execute();
    const row = (result.raw as WashTradingFlag[] | undefined)?.[0];
    if (!row) return null;
    this.audit.warn({
      action: 'commission.wash_trading.flag',
      resourceType: 'order',
      resourceId: payload.orderId,
      meta: { rule, buyerId: payload.buyerId, sellerId, shopId: payload.shopId, details },
    });
    return row;
  }
}
