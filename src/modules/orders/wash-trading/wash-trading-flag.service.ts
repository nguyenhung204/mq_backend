import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  ORDER_SALES_ELIGIBLE_EVENT,
  OrderSalesEligiblePayload,
  SUB_ACCOUNT_REFERRAL_EVENT,
} from '../../../common/constants/order-events';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { ForbiddenActionException } from '../../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../../common/pagination';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { UserRole } from '../../../common/constants/user-role';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { MlmClosure } from '../../mlm/entities/mlm-closure.entity';
import { User } from '../../users/entities/user.entity';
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
/** Page size and hard cap per entity query (cap = pages x size rows). */
const ACCOUNT_ROWS_CAP = 500;
const ACCOUNT_MAX_PAGES = 10;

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

  /**
   * C4 rule SUB_ACCOUNT_REFERRAL: raised only when a REFERRAL commission was really credited to the owner of the buyer's
   * sub-account account (the referral listener announces it after the credit). Flag only: nothing is blocked.
   */
  @OnEvent(SUB_ACCOUNT_REFERRAL_EVENT)
  async handleSubAccountReferral(payload: OrderSalesEligiblePayload): Promise<void> {
    try {
      const m = this.dataSource.manager;
      const shop = await m.getRepository(Shop).findOne({ where: { id: payload.shopId } });
      if (!shop) return;
      const sub = await this.subAccountLink(m, payload.buyerId);
      if (sub) await this.raise(payload, shop.ownerId, 'SUB_ACCOUNT_REFERRAL', sub);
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
    if (!shop) return [];
    const sellerId = shop.ownerId;
    const raised: WashTradingFlag[] = [];

    if (shop.ownerId === payload.buyerId) return raised;

    // (a) referral lineage links buyer and seller
    const link = await this.referralLink(m, sellerId, payload.buyerId);
    if (link) {
      const f = await this.raise(payload, sellerId, 'REFERRAL_CHAIN_LINK', link);
      if (f) raised.push(f);
    }

    // (b) buyer's payout account equals the seller's or an upline's.
    // Cheapest check first: a buyer with no bank account on file ends it.
    const buyerKeys = await this.accountKeys(m, [payload.buyerId], true);
    if (buyerKeys.size === 0) return raised;

    const uplines = await this.uplineIds(m, [sellerId, payload.buyerId]);
    const parties = new Map<string, Party>();
    for (const id of uplines.get(payload.buyerId) ?? []) parties.set(id, 'BUYER_UPLINE');
    for (const id of uplines.get(sellerId) ?? []) parties.set(id, 'SELLER_UPLINE');
    parties.set(sellerId, 'SELLER');
    parties.delete(payload.buyerId);

    if (parties.size > 0) {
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

  /** Service-level gate (F8): ALL or APPROVE scope on VIEW_AUDIT_LOG only. */
  assertCanView(actor: { roles: UserRole[] }): void {
    const scope = resolvePermissionScope(actor.roles, Permission.VIEW_AUDIT_LOG);
    if (scope !== PermissionScope.ALL && scope !== PermissionScope.APPROVE) {
      throw new ForbiddenActionException();
    }
  }

  async list(
    actor: { roles: UserRole[] },
    filter: PaginationInput & { rule?: WashTradingRule },
  ) {
    this.assertCanView(actor);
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

  private async subAccountLink(
    m: EntityManager,
    buyerId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await m.getRepository(User).findOne({
      where: { id: buyerId },
      select: { id: true, parentAccountId: true, rootAccountId: true },
    });
    if (!row?.parentAccountId) return null;
    return {
      ownerAccountId: row.parentAccountId,
      rootAccountId: row.rootAccountId ?? row.parentAccountId,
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

  /** One query for several users: descendantId -> its ancestor ids. */
  private async uplineIds(
    m: EntityManager,
    userIds: string[],
  ): Promise<Map<string, string[]>> {
    const rows = await m
      .getRepository(MlmClosure)
      .createQueryBuilder('c')
      .select(['c.ancestorId', 'c.descendantId'])
      .where('c.descendant_id IN (:...ids)', { ids: userIds })
      .andWhere('c.depth > 0')
      .andWhere('c.depth <= :maxDepth', { maxDepth: UPLINE_MAX_DEPTH })
      .getMany();
    const out = new Map<string, string[]>();
    for (const r of rows) {
      const list = out.get(r.descendantId) ?? [];
      list.push(r.ancestorId);
      out.set(r.descendantId, list);
    }
    return out;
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
    const payouts = await this.pages(
      (skip, take) =>
        m
          .getRepository(PayoutRequest)
          .createQueryBuilder('p')
          .select(['p.id', 'p.userId', 'p.bankInfo'])
          .where('p.user_id IN (:...ids)', { ids: userIds })
          .orderBy('p.id', 'ASC')
          .skip(skip)
          .take(take)
          .getMany(),
      'payout_requests',
    );
    for (const p of payouts) add(accountFingerprint(p.bankInfo?.accountNumber), p.userId, 'PAYOUT');
    const shops = await this.pages(
      (skip, take) =>
        m
          .getRepository(Shop)
          .createQueryBuilder('s')
          .select(['s.id', 's.ownerId', 's.bankInfo'])
          .where('s.owner_id IN (:...ids)', { ids: userIds })
          .orderBy('s.id', 'ASC')
          .skip(skip)
          .take(take)
          .getMany(),
      'shops',
    );
    for (const s of shops) add(accountFingerprint(s.bankInfo?.accountNumber), s.ownerId, 'SHOP');
    if (includeRma) {
      // A plain buyer's bank account lives on their RMA refund details.
      const rmas = await this.pages(
        (skip, take) =>
          m
            .getRepository(RmaRequest)
            .createQueryBuilder('r')
            .select(['r.id', 'r.buyerId', 'r.bankInfo'])
            .where('r.buyer_id IN (:...ids)', { ids: userIds })
            .orderBy('r.id', 'ASC')
            .skip(skip)
            .take(take)
            .getMany(),
        'rma_requests',
      );
      for (const r of rmas) add(accountFingerprint(r.bankInfo?.accountNumber), r.buyerId, 'RMA');
    }
    return out;
  }

  /**
   * Reads every page (ORDER BY id, so the walk is deterministic) up to
   * ACCOUNT_MAX_PAGES. A matching account can therefore only be missed when
   * the hard cap is hit, and that is audited (never silent).
   */
  private async pages<T>(
    fetch: (skip: number, take: number) => Promise<T[]>,
    what: string,
  ): Promise<T[]> {
    const all: T[] = [];
    for (let page = 0; page < ACCOUNT_MAX_PAGES; page += 1) {
      const rows = await fetch(page * ACCOUNT_ROWS_CAP, ACCOUNT_ROWS_CAP);
      all.push(...rows);
      if (rows.length < ACCOUNT_ROWS_CAP) return all;
    }
    this.audit.warn({
      action: 'commission.wash_trading.cap_reached',
      meta: { source: what, rows: all.length, maxPages: ACCOUNT_MAX_PAGES },
    });
    return all;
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
