import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../../common/errors/domain.exceptions';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  RefundCaseSource,
  RefundCaseStatus,
  ALL_REFUND_CASE_STATUSES,
} from './refund-case.constants';
import { decimalToCents } from './refund-case-money';

export interface RefundCaseFilter {
  status?: RefundCaseStatus[];
  source?: RefundCaseSource;
  shopId?: string;
  buyerId?: string;
  orderCode?: string;
  /** created_at >= from (instant) */
  from?: Date;
  /** created_at < to (instant, exclusive) */
  to?: Date;
  minCents?: bigint;
  maxCents?: bigint;
  overdue?: boolean;
  partial?: boolean;
  /** C3a: region of the order (accounting export only). */
  region?: string;
  /** Visibility scoping of the own-routes: only cases of this buyer / of the shops of this owner. */
  ownBuyerId?: string;
  ownShopOwnerId?: string;
}

export const bad = (message: string, details?: unknown) =>
  new DomainException(
    ErrorCode.REFUND_CASE_INVALID,
    message,
    HttpStatus.BAD_REQUEST,
    details,
  );

export const MAX_RANGE_DAYS = 366;
const TAIPEI_MS = 8 * 3600_000;

/** A real YYYY-MM-DD calendar date read as an Asia/Taipei day; returns the instant that day began. */
export function taipeiDateStart(d: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw bad('Dates must be YYYY-MM-DD');
  const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, day));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== mo - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw bad(`Not a real calendar date: ${d}`);
  }
  return new Date(probe.getTime() - TAIPEI_MS);
}

export function parseRefundCaseFilter(
  q: {
    status?: string;
    source?: RefundCaseSource;
    shopId?: string;
    buyerId?: string;
    orderCode?: string;
    from?: string;
    to?: string;
    minAmount?: string;
    maxAmount?: string;
    overdue?: string;
    kind?: string;
    region?: string;
  },
  opts: { requireRange?: boolean } = {},
): RefundCaseFilter {
  const f: RefundCaseFilter = {};
  if (q.status) {
    const list = q.status
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of list) {
      if (!ALL_REFUND_CASE_STATUSES.includes(s as RefundCaseStatus))
        throw bad(`Unknown status: ${s}`);
    }
    f.status = list as RefundCaseStatus[];
  }
  if (q.source) f.source = q.source;
  if (q.shopId) f.shopId = q.shopId;
  if (q.buyerId) f.buyerId = q.buyerId;
  if (q.orderCode) f.orderCode = q.orderCode;
  if (q.from) f.from = taipeiDateStart(q.from);
  if (q.to) f.to = new Date(taipeiDateStart(q.to).getTime() + 86_400_000);
  if (opts.requireRange && (!q.from || !q.to))
    throw bad('from and to (YYYY-MM-DD) are required');
  // one-sided range: the other end is derived so the 366-day rule applies the same way
  const span = MAX_RANGE_DAYS * 86_400_000;
  if (f.from && !f.to) f.to = new Date(f.from.getTime() + span);
  if (f.to && !f.from) f.from = new Date(f.to.getTime() - span);
  if (f.from && f.to && f.from >= f.to) throw bad('from must not be after to');
  if (
    f.from &&
    f.to &&
    f.to.getTime() - f.from.getTime() > MAX_RANGE_DAYS * 86_400_000
  ) {
    throw bad(`The date range is limited to ${MAX_RANGE_DAYS} days`);
  }
  if (q.minAmount) f.minCents = decimalToCents(q.minAmount);
  if (q.maxAmount) f.maxCents = decimalToCents(q.maxAmount);
  if (f.minCents != null && f.maxCents != null && f.minCents > f.maxCents)
    throw bad('minAmount must not exceed maxAmount');
  if (q.overdue) f.overdue = q.overdue === 'true';
  if (q.kind) f.partial = q.kind === 'partial';
  if (q.region) f.region = q.region;
  return f;
}

export const CASE_FROM = `
  FROM refund_cases c
  JOIN orders o ON o.id = c.order_id
  JOIN shops s ON s.id = c.shop_id
  JOIN users b ON b.id = c.buyer_id`;

/**
 * ONE WHERE builder for the tracking list, its summary and the export (INV-R5: their filters cannot
 * diverge). `overdueDays` null = the setting is off: nothing is overdue.
 */
export function buildCaseWhere(
  f: RefundCaseFilter,
  ctx: { now: Date; overdueDays: number | null },
  params: unknown[] = [],
): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.status?.length) where.push(`c.status = ANY(${p(f.status)}::text[])`);
  if (f.source) where.push(`c.source_type = ${p(f.source)}`);
  if (f.shopId) where.push(`c.shop_id = ${p(f.shopId)}`);
  if (f.buyerId) where.push(`c.buyer_id = ${p(f.buyerId)}`);
  if (f.orderCode) where.push(`o.code = ${p(f.orderCode)}`);
  if (f.from) where.push(`c.created_at >= ${p(f.from)}`);
  if (f.to) where.push(`c.created_at < ${p(f.to)}`);
  if (f.minCents != null)
    where.push(`c.amount_cents >= ${p(f.minCents.toString())}::bigint`);
  if (f.maxCents != null)
    where.push(`c.amount_cents <= ${p(f.maxCents.toString())}::bigint`);
  if (f.partial != null) where.push(`c.is_partial = ${p(f.partial)}`);
  if (f.region) where.push(`o.region_code = ${p(f.region)}`);
  if (f.ownBuyerId) where.push(`c.buyer_id = ${p(f.ownBuyerId)}`);
  if (f.ownShopOwnerId) where.push(`s.owner_id = ${p(f.ownShopOwnerId)}`);
  if (f.overdue != null) {
    if (ctx.overdueDays == null) {
      where.push(f.overdue ? 'FALSE' : 'TRUE');
    } else {
      const cutoff = p(
        new Date(ctx.now.getTime() - ctx.overdueDays * 86_400_000),
      );
      const expr = `(c.status <> 'CLOSED' AND c.created_at <= ${cutoff})`;
      where.push(f.overdue ? expr : `NOT ${expr}`);
    }
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}
