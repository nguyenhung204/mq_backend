import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PaginationInput, getSkipTake, toPaginatedData } from '../../common/pagination';
import { isQuarterPeriodKey } from '../commission/settlement-time';
import { centsToDecimal } from '../orders/refund-cases/refund-case-money';
import { dividendCreditNotFound, dividendInvalid, dividendSettlementNotFound } from './dividend.errors';

interface SettlementDbRow {
  id: string;
  quarter: string;
  status: string;
  pool_cents: string;
  remainder_cents: string;
  paid_total_twd_cents: string;
  total_slots: number;
  item_count: number;
  tax_bps: number;
  rate_intervals: unknown;
  fx_rate: number;
  point_usd_value: number;
  lock_at: Date;
  snapshot_at: Date;
  report_hash: string;
  finished_at: Date | null;
  meta: Record<string, unknown> | null;
  created_at: Date;
  n_pending?: number;
  n_credited?: number;
  n_skipped_zero?: number;
  n_skipped_no_wallet?: number;
  n_failing?: number;
}

const SETTLEMENT_COLUMNS = `s.id, s.quarter, s.status, s.pool_cents::text AS pool_cents, s.remainder_cents::text AS remainder_cents,
  s.paid_total_twd_cents::text AS paid_total_twd_cents, s.total_slots, s.item_count, s.tax_bps, s.rate_intervals, s.fx_rate,
  s.point_usd_value, s.lock_at, s.snapshot_at, s.report_hash, s.finished_at, s.meta, s.created_at`;

const COUNTS = `LEFT JOIN LATERAL (
    SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS n_pending,
           COUNT(*) FILTER (WHERE status = 'CREDITED')::int AS n_credited,
           COUNT(*) FILTER (WHERE status = 'SKIPPED_ZERO')::int AS n_skipped_zero,
           COUNT(*) FILTER (WHERE status = 'SKIPPED_NO_WALLET')::int AS n_skipped_no_wallet,
           COUNT(*) FILTER (WHERE status = 'PENDING' AND attempts > 0)::int AS n_failing
      FROM dividend_settlement_items WHERE quarter = s.quarter) c ON TRUE`;

/** money on the wire: the cents as a string plus the decimal text (never a float) */
const money = (cents: string) => ({ cents, amount: centsToDecimal(cents) });

export function toSettlementView(r: SettlementDbRow) {
  const retained = BigInt(r.pool_cents) - BigInt(r.paid_total_twd_cents);
  return {
    id: r.id,
    quarter: r.quarter,
    status: r.status,
    pool: money(r.pool_cents),
    /** the "difference income" line of the report (what flooring to whole TWD leaves) */
    remainder: money(r.remainder_cents),
    /** sum of the items CREDITED (0 until COMPLETED) */
    paidTotal: money(r.paid_total_twd_cents),
    /** pool - paid: remainder plus every share of an account that could not be paid (kept by the company); only meaningful once COMPLETED */
    companyRetained: r.status === 'COMPLETED' ? money(retained.toString()) : null,
    totalSlots: r.total_slots,
    itemCount: r.item_count,
    counts:
      r.n_pending === undefined
        ? null
        : { pending: r.n_pending, credited: r.n_credited, skippedZero: r.n_skipped_zero, skippedNoWallet: r.n_skipped_no_wallet, failing: r.n_failing },
    taxBps: r.tax_bps,
    rateIntervals: r.rate_intervals,
    fxRateTwdUsd: r.fx_rate,
    pointUsdValue: r.point_usd_value,
    lockAt: r.lock_at.toISOString(),
    snapshotAt: r.snapshot_at.toISOString(),
    reportHash: r.report_hash,
    finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
    meta: r.meta,
    createdAt: r.created_at.toISOString(),
  };
}

interface ItemDbRow {
  id: string;
  quarter: string;
  user_id: string;
  email?: string | null;
  full_name?: string | null;
  slots: number;
  amount_twd_cents: string;
  points: string;
  status: string;
  wallet_tx_id: string | null;
  credited_at: Date | null;
  meta: Record<string, unknown> | null;
  settlement_status?: string;
  attempts?: number;
  last_error?: string | null;
}

const toItem = (r: ItemDbRow, admin: boolean) => ({
  id: r.id,
  quarter: r.quarter,
  ...(admin ? { userId: r.user_id, email: r.email ?? null, fullName: r.full_name ?? null } : {}),
  slots: r.slots,
  amountTwd: money(r.amount_twd_cents),
  points: r.points,
  status: r.status,
  walletTxId: r.wallet_tx_id,
  creditedAt: r.credited_at ? r.credited_at.toISOString() : null,
  meta: r.meta,
  ...(admin ? { attempts: r.attempts ?? 0, lastError: r.last_error ?? null } : {}),
  ...(r.settlement_status ? { settlementStatus: r.settlement_status } : {}),
});

/** C5 read side: the admin screens and the owner's own dividend lines. Plain reads, never a write. */
@Injectable()
export class DividendSettlementQueryService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async list(page: PaginationInput) {
    const { skip, take } = getSkipTake(page);
    const [{ n }] = (await this.dataSource.query(`SELECT COUNT(*)::int AS n FROM dividend_settlements`)) as Array<{ n: number }>;
    const rows: SettlementDbRow[] = await this.dataSource.query(
      `SELECT ${SETTLEMENT_COLUMNS}, c.n_pending, c.n_credited, c.n_skipped_zero, c.n_skipped_no_wallet, c.n_failing
         FROM dividend_settlements s ${COUNTS} ORDER BY s.quarter DESC LIMIT $1 OFFSET $2`,
      [take, skip],
    );
    return toPaginatedData(rows.map(toSettlementView), n, page);
  }

  async detail(quarter: string, page: PaginationInput, status?: string) {
    if (!isQuarterPeriodKey(quarter)) throw dividendInvalid('quarter must look like 2026Q4', { field: 'quarter' });
    const [s]: SettlementDbRow[] = await this.dataSource.query(
      `SELECT ${SETTLEMENT_COLUMNS}, c.n_pending, c.n_credited, c.n_skipped_zero, c.n_skipped_no_wallet, c.n_failing
         FROM dividend_settlements s ${COUNTS} WHERE s.quarter = $1`,
      [quarter],
    );
    if (!s) throw dividendSettlementNotFound(quarter);
    const { skip, take } = getSkipTake(page);
    const params: unknown[] = [quarter];
    let where = 'i.quarter = $1';
    if (status) {
      params.push(status);
      where += ` AND i.status = $${params.length}`;
    }
    const [{ n }] = (await this.dataSource.query(`SELECT COUNT(*)::int AS n FROM dividend_settlement_items i WHERE ${where}`, params)) as Array<{ n: number }>;
    params.push(take, skip);
    const rows: ItemDbRow[] = await this.dataSource.query(
      `SELECT i.id, i.quarter, i.user_id, u.email, u.full_name, i.slots, i.amount_twd_cents::text AS amount_twd_cents, i.points::text AS points,
              i.status, i.wallet_tx_id, i.credited_at, i.meta, i.attempts, i.last_error
         FROM dividend_settlement_items i LEFT JOIN users u ON u.id = i.user_id
        WHERE ${where} ORDER BY i.amount_twd_cents DESC, i.user_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const paged = toPaginatedData(
      rows.map((r) => toItem(r, true)),
      n,
      page,
    );
    return { settlement: toSettlementView(s), items: paged.items, meta: paged.meta };
  }

  /** The signed-in account's own lines only: the user id comes from the token, never from the request. */
  async myCredits(userId: string, page: PaginationInput, quarter?: string) {
    const { skip, take } = getSkipTake(page);
    const params: unknown[] = [userId];
    let where = 'i.user_id = $1';
    if (quarter) {
      params.push(quarter);
      where += ` AND i.quarter = $${params.length}`;
    }
    const [{ n }] = (await this.dataSource.query(`SELECT COUNT(*)::int AS n FROM dividend_settlement_items i WHERE ${where}`, params)) as Array<{ n: number }>;
    params.push(take, skip);
    const rows: ItemDbRow[] = await this.dataSource.query(
      `SELECT i.id, i.quarter, i.user_id, i.slots, i.amount_twd_cents::text AS amount_twd_cents, i.points::text AS points, i.status,
              i.wallet_tx_id, i.credited_at, NULL::jsonb AS meta, s.status AS settlement_status
         FROM dividend_settlement_items i JOIN dividend_settlements s ON s.quarter = i.quarter
        WHERE ${where} ORDER BY i.quarter DESC, i.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPaginatedData(
      rows.map((r) => toItem(r, false)),
      n,
      page,
    );
  }

  /** One of MY lines; somebody else's id is a 404, exactly like an id that does not exist (IDOR). */
  async myCredit(userId: string, id: string) {
    const [r]: ItemDbRow[] = await this.dataSource.query(
      `SELECT i.id, i.quarter, i.user_id, i.slots, i.amount_twd_cents::text AS amount_twd_cents, i.points::text AS points, i.status,
              i.wallet_tx_id, i.credited_at, NULL::jsonb AS meta, s.status AS settlement_status
         FROM dividend_settlement_items i JOIN dividend_settlements s ON s.quarter = i.quarter
        WHERE i.id = $1 AND i.user_id = $2`,
      [id, userId],
    );
    if (!r) throw dividendCreditNotFound();
    return toItem(r, false);
  }
}
