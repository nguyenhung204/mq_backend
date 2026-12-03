import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DomainException } from '../../common/errors/domain.exceptions';
import { ErrorCode } from '../../common/errors/error-codes';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  buildCaseWhere,
  CASE_FROM,
  RefundCaseFilter,
  taipeiDateStart,
} from '../orders/refund-cases/refund-case-query';
import { centsToDecimal } from '../orders/refund-cases/refund-case-money';
import { SettingsService } from '../settings/settings.service';
import {
  grossSql,
  movementAtSql,
  movementSql,
  ORIGINAL_JOIN,
  walletTwdSql, roundingAppliesSql } from './commission-movement.sql';
import { ExportLimiter, leaseSeconds } from './export-limiter';
import { CellKind, CSV_BOM, csvRow, taipeiIso, utcIso } from './csv';

type Row = Record<string, unknown>;
type Q = (sql: string, params?: unknown[]) => Promise<Row[]>;

export const EXPORT_PAGE_SIZE = 1000;
/** Thrown after the #ERROR marker line so the HTTP response is aborted, not ended cleanly. */
export class ExportAbortedError extends Error {
  constructor(readonly rowsSent: number) {
    super(`export aborted after ${rowsSent} rows`);
  }
}

export const DEFAULT_MAX_ROWS = 100_000;
export const MAX_RANGE_DAYS = 366;
/** exports one user may run at the same time (each holds a snapshot connection while it streams) */
export const MAX_CONCURRENT_EXPORTS_PER_USER = 2;
export const EXPORT_STATEMENT_TIMEOUT_MS = 120_000;
/** a snapshot connection that nobody reads for this long is closed by the database */
export const EXPORT_IDLE_TX_TIMEOUT_MS = 300_000;

/** A totals line: header -> cell. Everything not named is empty. */
export type TotalsLine = Record<string, string>;

export interface ExportPlan {
  kind: 'refund_cases' | 'commission_ledger' | 'wallet_transactions' | 'dividend_settlements';
  filename: string;
  headers: string[];
  kinds: CellKind[];
  /** the filters as they were applied (audited) */
  filters: Record<string, unknown>;
  count(q: Q): Promise<number>;
  /** DB aggregates over the same filter (JSON shape of the summary endpoint) */
  totals(q: Q): Promise<Record<string, unknown>>;
  page(
    q: Q,
    cursor: Row | null,
    size: number,
  ): Promise<{ rows: Row[]; cursor: Row | null }>;
  cells(row: Row): Array<string | null>;
  totalsLines(totals: Record<string, unknown>): TotalsLine[];
}

const tooMany = (rows: number, max: number) =>
  new DomainException(
    ErrorCode.EXPORT_TOO_MANY_ROWS,
    `The export would have ${rows} rows (limit ${max}). Narrow the filters or the date range.`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    { rows, max },
  );

const badRange = (message: string) =>
  new DomainException(
    ErrorCode.REFUND_CASE_INVALID,
    message,
    HttpStatus.BAD_REQUEST,
  );

export function maxExportRows(): number {
  const v = Number(process.env.ACCOUNTING_EXPORT_MAX_ROWS);
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_MAX_ROWS;
}

/** from / to are Asia/Taipei dates (inclusive); returns [from 00:00, to+1 day 00:00) as instants. */
export function parseRange(from: string, to: string): { from: Date; to: Date } {
  const a = taipeiDateStart(from);
  const b = new Date(taipeiDateStart(to).getTime() + 86_400_000);
  if (a >= b) throw badRange('from must not be after to');
  if ((b.getTime() - a.getTime()) / 86_400_000 > MAX_RANGE_DAYS)
    throw badRange(`The date range is limited to ${MAX_RANGE_DAYS} days`);
  return { from: a, to: b };
}

const text = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean'
      ? String(v)
      : '';
const cents = (v: unknown) => centsToDecimal(text(v) || '0');
const str = (v: unknown) => (v == null ? null : text(v));

/**
 * C2-4: accounting exports for reconciliation. Three CSVs (refund cases with their event history,
 * commission ledger movements, wallet transactions) plus a JSON summary for each.
 *
 * Reconciliation (INV-R5): the CSV rows, the totals lines at its end and the summary endpoint all read the
 * same filter (one WHERE builder per export) inside ONE REPEATABLE READ snapshot, and the totals are DB
 * aggregates (SUM over bigint cents), never a float fold of the listed rows. Memory is bounded: rows are
 * read by keyset pages of EXPORT_PAGE_SIZE and written as they come; a row cap (ACCOUNTING_EXPORT_MAX_ROWS,
 * default 100000) refuses oversize exports with 422 before any byte is sent.
 */
@Injectable()
export class AccountingExportService {
  /** Test seams. */
  now: () => Date = () => new Date();
  pageSize = EXPORT_PAGE_SIZE;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
    private readonly settings: SettingsService,
    private readonly limiter: ExportLimiter,
  ) {}

  // ───────────────────────── plans ─────────────────────────

  async refundCasesPlan(filter: RefundCaseFilter): Promise<ExportPlan> {
    const now = this.now();
    const od = await this.settings.get('refundOverdueDays');
    const ctx = { now, overdueDays: typeof od === 'number' ? od : null };
    const base = () => buildCaseWhere(filter, ctx);
    const EV = `${CASE_FROM} JOIN refund_case_events e ON e.case_id = c.id`;
    return {
      kind: 'refund_cases',
      filename: `refund-cases_${this.stamp(now)}.csv`,
      headers: [
        'case_id',
        'order_code',
        'source',
        'source_ref',
        'status_now',
        'shop_id',
        'shop_name',
        'buyer_id',
        'buyer_name',
        'buyer_email',
        'case_opened_taipei',
        'case_opened_utc',
        'event_seq',
        'event_at_taipei',
        'event_at_utc',
        'event_kind',
        'from_status',
        'to_status',
        'actor_role',
        'actor_id',
        'on_behalf_of',
        'note',
        'reference',
        'amount',
        'currency',
        'amount_counted',
        'display_amount',
        'display_currency',
        'fx_rate',
        'region',
      ],
      kinds: [
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'num',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'num',
        'text',
        'num',
        'num',
        'text',
        'num',
        'text',
      ],
      filters: serialiseCaseFilter(filter),
      count: async (q) => {
        const w = base();
        return Number(
          (await q(`SELECT COUNT(*)::int AS n ${EV} ${w.sql}`, w.params))[0].n,
        );
      },
      totals: async (q) => {
        const w = base();
        const events = Number(
          (await q(`SELECT COUNT(*)::int AS n ${EV} ${w.sql}`, w.params))[0].n,
        );
        const w2 = base();
        const perCur = await q(
          `SELECT c.currency, COUNT(*)::int AS cases, COALESCE(SUM(c.amount_cents), 0)::text AS cents ${CASE_FROM} ${w2.sql} GROUP BY c.currency ORDER BY c.currency`,
          w2.params,
        );
        return {
          rowCount: events,
          caseCount: perCur.reduce((a, r) => a + Number(r.cases), 0),
          /** sum of case amounts, each case once (the amount_counted column adds up to this) */
          amounts: perCur.map((r) => ({
            currency: String(r.currency),
            cases: Number(r.cases),
            total: cents(r.cents),
          })),
        };
      },
      page: async (q, cursor, size) => {
        const w = base();
        const params = w.params;
        let where = w.sql;
        if (cursor) {
          params.push(cursor.k, cursor.id, cursor.seq);
          const n = params.length;
          const cond = `(c.created_at, c.id, e.seq) > ($${n - 2}::timestamptz, $${n - 1}::uuid, $${n}::int)`;
          where = where ? `${where} AND ${cond}` : `WHERE ${cond}`;
        }
        params.push(size);
        const rows = await q(
          `SELECT c.id AS case_id, c.created_at::text AS k, c.created_at, o.code AS order_code, c.source_type, c.source_id, c.status AS status_now,
                  c.shop_id, s.name AS shop_name, c.buyer_id, b.full_name AS buyer_name, b.email AS buyer_email,
                  e.seq, e.at AS event_at, e.kind, e.from_status, e.to_status, e.actor_role, e.actor_id, e.on_behalf_of, e.note, e.reference,
                  c.amount_cents::text AS amount_cents, c.currency, c.display_amount_cents::text AS display_cents, c.display_currency, c.fx_rate, o.region_code AS region
           ${EV} ${where} ORDER BY c.created_at, c.id, e.seq LIMIT $${params.length}`,
          params,
        );
        const last = rows[rows.length - 1];
        return {
          rows,
          cursor: last ? { k: last.k, id: last.case_id, seq: last.seq } : null,
        };
      },
      cells: (r) => [
        str(r.case_id),
        str(r.order_code),
        str(r.source_type),
        str(r.source_id),
        str(r.status_now),
        str(r.shop_id),
        str(r.shop_name),
        str(r.buyer_id),
        str(r.buyer_name),
        str(r.buyer_email),
        taipeiIso(r.created_at as Date),
        utcIso(r.created_at as Date),
        String(r.seq),
        taipeiIso(r.event_at as Date),
        utcIso(r.event_at as Date),
        str(r.kind),
        str(r.from_status),
        str(r.to_status),
        str(r.actor_role),
        str(r.actor_id),
        str(r.on_behalf_of),
        str(r.note),
        str(r.reference),
        cents(r.amount_cents),
        str(r.currency),
        Number(r.seq) === 1 ? cents(r.amount_cents) : '0.00',
        r.display_cents == null ? null : cents(r.display_cents),
        str(r.display_currency),
        str(r.fx_rate),
        str(r.region),
      ],
      totalsLines: (t) => {
        const amounts = t.amounts as Array<{
          currency: string;
          cases: number;
          total: string;
        }>;
        const lines: TotalsLine[] = amounts.map((a, i) => ({
          case_id:
            i === 0
              ? `TOTAL cases=${text(t.caseCount)} events=${text(t.rowCount)}`
              : 'TOTAL',
          currency: a.currency,
          amount_counted: a.total,
        }));
        return lines.length ? lines : [{ case_id: 'TOTAL cases=0 events=0' }];
      },
    };
  }

  private static readonly MOVEMENT = movementSql('cl');
  private static readonly MV_AT = movementAtSql('cl');
  private static readonly GROSS = grossSql('cl');
  private static readonly PTS = `CASE WHEN cl.meta->>'points' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN round((cl.meta->>'points')::numeric * 100)::bigint ELSE 0::bigint END`;
  /** the column that adds up to the wallet (see walletTwdSql): informational rows are 0 */
  private static readonly WALLET_TWD = walletTwdSql();
  private static readonly WALLET_PTS = `CASE (${AccountingExportService.MOVEMENT}) WHEN 'CREDIT' THEN ${AccountingExportService.PTS} WHEN 'REVERSAL' THEN -(${AccountingExportService.PTS}) ELSE 0::bigint END`;
  private static readonly GROSS_TWD = `CASE WHEN (${AccountingExportService.MOVEMENT}) = 'REVERSAL' THEN 0::bigint ELSE ${AccountingExportService.GROSS} END`;
  /** MQ-03: the rounding difference of the row, 0 on rows where it does not count */
  private static readonly DIFF = (key: 'formulaTwdCents' | 'diffTwdCents' | 'diffPointsCents') =>
    `CASE WHEN ${roundingAppliesSql('cl', 'o')} THEN (cl.meta->'rounding'->>'${key}')::bigint ELSE 0::bigint END`;
  private static readonly HELD_TWD = `CASE WHEN (${AccountingExportService.MOVEMENT}) = 'PENDING' THEN round(cl.payout_amount * 100)::bigint ELSE 0::bigint END`;

  commissionLedgerPlan(
    range: { from: Date; to: Date },
    opts: { type?: string; beneficiaryId?: string; region?: string },
  ): ExportPlan {
    const X = AccountingExportService;
    const where = () => {
      const params: unknown[] = [range.from, range.to];
      // created_at <= the movement instant always, so created_at < to is implied: a cheap bound for the planner
      const w = [
        `(${X.MV_AT}) >= $1`,
        `(${X.MV_AT}) < $2`,
        'cl.created_at < $2',
      ];
      if (opts.type) {
        params.push(opts.type);
        w.push(`cl.type = $${params.length}`);
      }
      if (opts.beneficiaryId) {
        params.push(opts.beneficiaryId);
        w.push(`cl.beneficiary_user_id = $${params.length}`);
      }
      if (opts.region) {
        params.push(opts.region);
        w.push(`o.region_code = $${params.length}`);
      }
      return { sql: `WHERE ${w.join(' AND ')}`, params };
    };
    const FROM = `FROM commission_ledger cl LEFT JOIN orders o ON o.id = cl.source_order_id LEFT JOIN users u ON u.id = cl.beneficiary_user_id ${ORIGINAL_JOIN}`;
    const M = X.MOVEMENT;
    const headers = [
      'movement_id',
      'movement_at_taipei',
      'movement_at_utc',
      'row_created_utc',
      'movement',
      'ledger_type',
      'ledger_status',
      'order_code',
      'order_id',
      'beneficiary_id',
      'beneficiary_name',
      'beneficiary_email',
      'period',
      'rate_percent',
      'base_twd',
      'gross_twd',
      'wallet_twd',
      'wallet_points',
      'held_twd',
      'current_twd',
      'wallet_tx_id',
      'original_ledger_id',
      'void_reason',
      'region',
      'self_dealing',
      'formula_twd',
      'diff_twd',
      'diff_points',
    ];
    const numeric = new Set([
      'formula_twd',
      'diff_twd',
      'diff_points',
      'rate_percent',
      'base_twd',
      'gross_twd',
      'wallet_twd',
      'wallet_points',
      'held_twd',
      'current_twd',
    ]);
    return {
      kind: 'commission_ledger',
      filename: `commission-ledger_${this.stamp(range.from)}_${this.stamp(new Date(range.to.getTime() - 1))}.csv`,
      headers,
      kinds: headers.map((h) =>
        numeric.has(h) ? ('num' as const) : ('text' as const),
      ),
      filters: {
        from: utcIso(range.from),
        to: utcIso(range.to),
        dateAxis: 'credited_at for CREDIT, created_at otherwise',
        ...opts,
      },
      count: async (q) => {
        const w = where();
        return Number(
          (await q(`SELECT COUNT(*)::int AS n ${FROM} ${w.sql}`, w.params))[0]
            .n,
        );
      },
      totals: async (q) => {
        const w = where();
        const rows = await q(
          `SELECT ${M} AS movement, COUNT(*)::int AS n,
                  COALESCE(SUM(${X.GROSS_TWD}), 0)::text AS gross, COALESCE(SUM(${X.WALLET_TWD}), 0)::text AS wallet_twd,
                  COALESCE(SUM(${X.WALLET_PTS}), 0)::text AS wallet_pts, COALESCE(SUM(${X.HELD_TWD}), 0)::text AS held
           ${FROM} ${w.sql} GROUP BY 1 ORDER BY 1`,
          w.params,
        );
        const [diff] = await q(
          `SELECT COALESCE(SUM(${X.DIFF('diffTwdCents')}), 0)::text AS twd, COALESCE(SUM(${X.DIFF('diffPointsCents')}), 0)::text AS points
           ${FROM} ${w.sql}`,
          w.params,
        );
        const by = Object.fromEntries(
          rows.map((r) => [
            String(r.movement),
            {
              rows: Number(r.n),
              grossTwd: cents(r.gross),
              walletTwd: cents(r.wallet_twd),
              walletPoints: cents(r.wallet_pts),
              heldTwd: cents(r.held),
            },
          ]),
        );
        return {
          rowCount: rows.reduce((a, r) => a + Number(r.n), 0),
          byMovement: by,
          /** "khoản thu từ tính toán chênh lệch": cut off by truncation, kept by the company */
          roundingDifference: { twd: cents(diff.twd), points: cents(diff.points) },
          dateAxis:
            'CREDIT rows by credited_at (the wallet transaction instant), all other rows by created_at',
          /** the wallet_twd / wallet_points columns add up to this (PENDING / VOID rows are 0 there) */
          walletNet: {
            twd: centsToDecimal(
              rows.reduce((a, r) => a + BigInt(String(r.wallet_twd)), 0n),
            ),
            points: centsToDecimal(
              rows.reduce((a, r) => a + BigInt(String(r.wallet_pts)), 0n),
            ),
          },
        };
      },
      page: async (q, cursor, size) => {
        const w = where();
        const params = w.params;
        let sql = w.sql;
        if (cursor) {
          params.push(cursor.k, cursor.id);
          sql += ` AND ((${X.MV_AT}), cl.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
        }
        params.push(size);
        const rows = await q(
          `SELECT cl.id, (${X.MV_AT})::text AS k, (${X.MV_AT}) AS movement_at, cl.created_at, ${M} AS movement, cl.type, cl.status, o.code AS order_code, cl.source_order_id,
                  cl.beneficiary_user_id, u.full_name AS beneficiary_name, u.email AS beneficiary_email, cl.period_year_month,
                  cl.rate_percent::text AS rate_percent, cl.base_amount::text AS base_amount,
                  (${X.GROSS_TWD})::text AS gross_cents, (${X.WALLET_TWD})::text AS wallet_twd_cents, (${X.WALLET_PTS})::text AS wallet_pts_cents,
                  (${X.HELD_TWD})::text AS held_cents,
                  round(cl.payout_amount * 100)::bigint::text AS current_cents, cl.wallet_tx_id, cl.meta->>'originalLedgerId' AS original_id, cl.meta->>'voidReason' AS void_reason,
                  o.region_code AS region,
                  COALESCE(cl.meta->>'selfDealing', orig.meta->>'selfDealing') AS self_dealing,
                  (${X.DIFF('formulaTwdCents')})::text AS formula_cents, (${X.DIFF('diffTwdCents')})::text AS diff_cents,
                  (${X.DIFF('diffPointsCents')})::text AS diff_pts_cents
           ${FROM} ${sql} ORDER BY (${X.MV_AT}), cl.id LIMIT $${params.length}`,
          params,
        );
        const last = rows[rows.length - 1];
        return { rows, cursor: last ? { k: last.k, id: last.id } : null };
      },
      cells: (r) => [
        str(r.id),
        taipeiIso(r.movement_at as Date),
        utcIso(r.movement_at as Date),
        utcIso(r.created_at as Date),
        str(r.movement),
        str(r.type),
        str(r.status),
        str(r.order_code),
        str(r.source_order_id),
        str(r.beneficiary_user_id),
        str(r.beneficiary_name),
        str(r.beneficiary_email),
        str(r.period_year_month),
        str(r.rate_percent),
        str(r.base_amount),
        cents(r.gross_cents),
        cents(r.wallet_twd_cents),
        cents(r.wallet_pts_cents),
        cents(r.held_cents),
        cents(r.current_cents),
        str(r.wallet_tx_id),
        str(r.original_id),
        str(r.void_reason),
        str(r.region),
        str(r.self_dealing),
        cents(r.formula_cents),
        cents(r.diff_cents),
        cents(r.diff_pts_cents),
      ],
      totalsLines: (t) => {
        const by = t.byMovement as Record<
          string,
          {
            rows: number;
            grossTwd: string;
            walletTwd: string;
            walletPoints: string;
            heldTwd: string;
          }
        >;
        const lines: TotalsLine[] = Object.entries(by).map(([mv, v]) => ({
          movement_id: `TOTAL ${mv} rows=${v.rows}`,
          movement: mv,
          gross_twd: v.grossTwd,
          wallet_twd: v.walletTwd,
          wallet_points: v.walletPoints,
          held_twd: v.heldTwd,
        }));
        const net = t.walletNet as { twd: string; points: string };
        lines.push({
          movement_id: `TOTAL WALLET NET rows=${text(t.rowCount)}`,
          wallet_twd: net.twd,
          wallet_points: net.points,
        });
        const diff = t.roundingDifference as { twd: string; points: string };
        lines.push({
          movement_id: 'TOTAL ROUNDING DIFFERENCE (khoản thu từ tính toán chênh lệch)',
          diff_twd: diff.twd,
          diff_points: diff.points,
        });
        return lines;
      },
    };
  }

  walletTransactionsPlan(
    range: { from: Date; to: Date },
    opts: { reason?: string; userId?: string; region?: string },
  ): ExportPlan {
    const where = () => {
      const params: unknown[] = [range.from, range.to];
      const w = ['wt.created_at >= $1', 'wt.created_at < $2'];
      if (opts.reason) {
        params.push(opts.reason);
        w.push(`wt.reason = $${params.length}`);
      }
      if (opts.userId) {
        params.push(opts.userId);
        w.push(`wt.user_id = $${params.length}`);
      }
      if (opts.region) {
        params.push(opts.region);
        w.push(`o.region_code = $${params.length}`);
      }
      return { sql: `WHERE ${w.join(' AND ')}`, params };
    };
    // region of a wallet row = the region of the order behind it: through the commission ledger row the transaction
    // paid or reversed (ref_id). Both joins are on primary keys (at most one row each), so no row is multiplied.
    // Rows with no order behind them (payouts, admin adjustments, transfers) have no region.
    const FROM = `FROM wallet_transactions wt LEFT JOIN users u ON u.id = wt.user_id
      LEFT JOIN commission_ledger rcl ON wt.ref_type IN ('commission_ledger', 'commission_ledger_reverse') AND rcl.id = wt.ref_id
      LEFT JOIN orders o ON o.id = rcl.source_order_id`;
    const SIGNED = `CASE WHEN wt.direction = 'OUT' THEN -round(wt.amount * 100)::bigint ELSE round(wt.amount * 100)::bigint END`;
    return {
      kind: 'wallet_transactions',
      filename: `wallet-transactions_${this.stamp(range.from)}_${this.stamp(new Date(range.to.getTime() - 1))}.csv`,
      headers: [
        'tx_id',
        'created_taipei',
        'created_utc',
        'user_id',
        'user_name',
        'user_email',
        'direction',
        'reason',
        'amount_signed',
        'unit',
        'available_after',
        'frozen_after',
        'counterparty_user_id',
        'ref_type',
        'ref_id',
        'region',
      ],
      kinds: [
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'num',
        'text',
        'num',
        'num',
        'text',
        'text',
        'text',
        'text',
      ],
      filters: { from: utcIso(range.from), to: utcIso(range.to), ...opts },
      count: async (q) => {
        const w = where();
        return Number(
          (await q(`SELECT COUNT(*)::int AS n ${FROM} ${w.sql}`, w.params))[0]
            .n,
        );
      },
      totals: async (q) => {
        const w = where();
        const rows = await q(
          `SELECT wt.direction, wt.reason, COUNT(*)::int AS n, COALESCE(SUM(${SIGNED}), 0)::text AS signed ${FROM} ${w.sql} GROUP BY 1, 2 ORDER BY 1, 2`,
          w.params,
        );
        return {
          rowCount: rows.reduce((a, r) => a + Number(r.n), 0),
          unit: 'PTS',
          groups: rows.map((r) => ({
            direction: String(r.direction),
            reason: String(r.reason),
            rows: Number(r.n),
            amount: cents(r.signed),
          })),
          net: centsToDecimal(
            rows.reduce((a, r) => a + BigInt(String(r.signed)), 0n),
          ),
          in: centsToDecimal(
            rows
              .filter((r) => r.direction === 'IN')
              .reduce((a, r) => a + BigInt(String(r.signed)), 0n),
          ),
          out: centsToDecimal(
            rows
              .filter((r) => r.direction === 'OUT')
              .reduce((a, r) => a + BigInt(String(r.signed)), 0n),
          ),
        };
      },
      page: async (q, cursor, size) => {
        const w = where();
        const params = w.params;
        let sql = w.sql;
        if (cursor) {
          params.push(cursor.k, cursor.id);
          sql += ` AND (wt.created_at, wt.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
        }
        params.push(size);
        const rows = await q(
          `SELECT wt.id, wt.created_at::text AS k, wt.created_at, wt.user_id, u.full_name AS user_name, u.email AS user_email, wt.direction, wt.reason,
                  (${SIGNED})::text AS signed, round(wt.available_after * 100)::bigint::text AS avail, round(wt.frozen_after * 100)::bigint::text AS frozen,
                  wt.counterparty_user_id, wt.ref_type, wt.ref_id, o.region_code AS region
           ${FROM} ${sql} ORDER BY wt.created_at, wt.id LIMIT $${params.length}`,
          params,
        );
        const last = rows[rows.length - 1];
        return { rows, cursor: last ? { k: last.k, id: last.id } : null };
      },
      cells: (r) => [
        str(r.id),
        taipeiIso(r.created_at as Date),
        utcIso(r.created_at as Date),
        str(r.user_id),
        str(r.user_name),
        str(r.user_email),
        str(r.direction),
        str(r.reason),
        cents(r.signed),
        'PTS',
        cents(r.avail),
        cents(r.frozen),
        str(r.counterparty_user_id),
        str(r.ref_type),
        str(r.ref_id),
        str(r.region),
      ],
      totalsLines: (t) => {
        const groups = t.groups as Array<{
          direction: string;
          reason: string;
          rows: number;
          amount: string;
        }>;
        const lines: TotalsLine[] = groups.map((g) => ({
          tx_id: `TOTAL ${g.direction} ${g.reason} rows=${g.rows}`,
          direction: g.direction,
          reason: g.reason,
          amount_signed: g.amount,
          unit: 'PTS',
        }));
        lines.push({
          tx_id: `TOTAL NET rows=${text(t.rowCount)}`,
          amount_signed: String(t.net),
          unit: 'PTS',
        });
        return lines;
      },
    };
  }

  /**
   * C5-6: the dividend settlement lines (one per quarter and account) with their wallet transaction, plus TOTAL lines per
   * status, for the items, the pool and the remainder of the same filter (DB sums over bigint cents / numeric points).
   * `quarter` is optional (all quarters); the row cap still applies.
   */
  dividendSettlementsPlan(opts: { quarter?: string }): ExportPlan {
    const where = () => {
      const params: unknown[] = [];
      const w: string[] = [];
      if (opts.quarter) {
        params.push(opts.quarter);
        w.push(`i.quarter = $${params.length}`);
      }
      return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', params };
    };
    const FROM = `FROM dividend_settlement_items i LEFT JOIN users u ON u.id = i.user_id`;
    const headers = ['quarter', 'user_id', 'user_name', 'user_email', 'slots', 'amount_twd', 'points', 'wallet_tx_id', 'status', 'credited_taipei', 'credited_utc'];
    return {
      kind: 'dividend_settlements',
      filename: `dividend-settlements_${opts.quarter ?? 'all'}.csv`,
      headers,
      kinds: ['text', 'text', 'text', 'text', 'num', 'num', 'num', 'text', 'text', 'text', 'text'],
      filters: { ...opts },
      count: async (q) => {
        const w = where();
        return Number((await q(`SELECT COUNT(*)::int AS n ${FROM} ${w.sql}`, w.params))[0].n);
      },
      totals: async (q) => {
        const w = where();
        const groups = await q(
          `SELECT i.status, COUNT(*)::int AS n, COALESCE(SUM(i.amount_twd_cents), 0)::text AS cents, COALESCE(SUM(i.points), 0)::text AS points
             ${FROM} ${w.sql} GROUP BY 1 ORDER BY 1`,
          w.params,
        );
        const sw = opts.quarter ? 'WHERE s.quarter = $1' : '';
        const [pool] = await q(
          `SELECT COUNT(*)::int AS n, COALESCE(SUM(s.pool_cents), 0)::text AS pool, COALESCE(SUM(s.remainder_cents), 0)::text AS remainder
             FROM dividend_settlements s ${sw}`,
          opts.quarter ? [opts.quarter] : [],
        );
        // MQ-03: parts of a point cut off when each share was converted (only whole-point items, i.e. made under this rule).
        // A share under one point (SKIPPED_ZERO) is cut entirely, so it counts too.
        const [cut] = await q(
          `SELECT COALESCE(SUM(trunc((x.amount_twd_cents::numeric / 100) * s.fx_rate::text::numeric / s.point_usd_value::text::numeric, 2) - x.points)
                    FILTER (WHERE x.points = trunc(x.points)), 0)::text AS points
             FROM dividend_settlement_items x JOIN dividend_settlements s ON s.quarter = x.quarter ${sw}`,
          opts.quarter ? [opts.quarter] : [],
        );
        const sumCents = groups.reduce((a, r) => a + BigInt(String(r.cents)), 0n);
        return {
          rowCount: groups.reduce((a, r) => a + Number(r.n), 0),
          unit: 'TWD',
          groups: groups.map((r) => ({ status: String(r.status), rows: Number(r.n), amountTwd: cents(r.cents), points: text(r.points) })),
          itemsTotalTwd: centsToDecimal(sumCents),
          settlements: Number(pool.n),
          poolTwd: cents(pool.pool),
          remainderTwd: cents(pool.remainder),
          pointsCut: text(cut.points),
        };
      },
      page: async (q, cursor, size) => {
        const w = where();
        const params = w.params;
        let sql = w.sql;
        if (cursor) {
          params.push(cursor.q, cursor.id);
          sql += `${sql ? ' AND' : 'WHERE'} (i.quarter, i.id) > ($${params.length - 1}::varchar, $${params.length}::uuid)`;
        }
        params.push(size);
        const rows = await q(
          `SELECT i.id, i.quarter, i.user_id, u.full_name AS user_name, u.email AS user_email, i.slots, i.amount_twd_cents::text AS cents,
                  i.points::text AS points, i.wallet_tx_id, i.status, i.credited_at
             ${FROM} ${sql} ORDER BY i.quarter, i.id LIMIT $${params.length}`,
          params,
        );
        const last = rows[rows.length - 1];
        return { rows, cursor: last ? { q: last.quarter, id: last.id } : null };
      },
      cells: (r) => [
        str(r.quarter),
        str(r.user_id),
        str(r.user_name),
        str(r.user_email),
        text(r.slots),
        cents(r.cents),
        text(r.points),
        str(r.wallet_tx_id),
        str(r.status),
        r.credited_at ? taipeiIso(r.credited_at as Date) : null,
        r.credited_at ? utcIso(r.credited_at as Date) : null,
      ],
      totalsLines: (t) => {
        const groups = t.groups as Array<{ status: string; rows: number; amountTwd: string; points: string }>;
        const lines: TotalsLine[] = groups.map((g) => ({
          quarter: `TOTAL ${g.status} rows=${g.rows}`,
          status: g.status,
          amount_twd: g.amountTwd,
          points: g.points,
        }));
        lines.push({ quarter: `TOTAL ITEMS rows=${text(t.rowCount)}`, amount_twd: String(t.itemsTotalTwd) });
        lines.push({ quarter: `TOTAL POOL settlements=${text(t.settlements)}`, amount_twd: String(t.poolTwd) });
        lines.push({ quarter: `TOTAL REMAINDER settlements=${text(t.settlements)}`, amount_twd: String(t.remainderTwd) });
        lines.push({ quarter: 'TOTAL POINTS CUT (khoản thu từ tính toán chênh lệch)', points: String(t.pointsCut) });
        return lines;
      },
    };
  }

  // ───────────────────────── run ─────────────────────────

  private stamp(d: Date): string {
    return new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  }

  private async snapshot<T>(fn: (q: Q) => Promise<T>): Promise<T> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction('REPEATABLE READ');
      const out = await fn(
        (sql, params) => qr.query(sql, params) as Promise<Row[]>,
      );
      await qr.rollbackTransaction(); // read only
      return out;
    } catch (e) {
      if (qr.isTransactionActive)
        await qr.rollbackTransaction().catch(() => undefined);
      throw e;
    } finally {
      await qr.release();
    }
  }

  /** Row count and totals of the plan in one snapshot (the summary endpoints). */
  async summary(plan: ExportPlan) {
    return this.snapshot(async (q) => {
      const rowCount = await plan.count(q);
      return { filters: plan.filters, ...(await plan.totals(q)), rowCount };
    });
  }

  /** Test seams. */
  /** heartbeat period of the lease (a third of the lease length) */
  heartbeatMs = () => Math.max(50, (leaseSeconds() * 1000) / 3);
  statementTimeoutMs = EXPORT_STATEMENT_TIMEOUT_MS;
  idleInTransactionTimeoutMs = EXPORT_IDLE_TX_TIMEOUT_MS;

  /**
   * Everything that can fail happens BEFORE the first byte is sent: the per-user concurrency slot, the
   * snapshot (with statement / idle timeouts), the row cap (422), the totals and the first page. The returned
   * generator continues in the SAME snapshot, so the counts cannot drift. A failure after that point ends the
   * file with an `#ERROR` line (never a 200 CSV that looks complete), writes `admin.export.<kind>.failed`
   * and still releases the connection. `dispose` is idempotent and must be called when the response closes.
   */
  async open(
    plan: ExportPlan,
    actor: Pick<AuthUser, 'id'>,
  ): Promise<{
    filename: string;
    chunks: AsyncGenerator<string>;
    dispose: () => Promise<void>;
  }> {
    const max = maxExportRows();
    const leaseId = await this.limiter.acquire(actor.id); // 429 / 503 before anything else is opened
    const lease = { lost: false };
    // heartbeat: a running export keeps its lease; a leaked one expires on its own
    const beat = setInterval(() => {
      void this.limiter
        .renew(actor.id, leaseId)
        .then((ok) => {
          if (!ok) lease.lost = true;
        })
        .catch(() => undefined);
    }, this.heartbeatMs());
    beat.unref?.();
    const qr = this.dataSource.createQueryRunner();
    let disposed = false;
    const dispose = async () => {
      if (disposed) return;
      disposed = true;
      clearInterval(beat);
      try {
        // the database connection first: it must go back to the pool whatever Redis does
        try {
          if (qr.isTransactionActive) await qr.rollbackTransaction();
        } catch {
          /* the session may already be gone (idle timeout) */
        }
        try {
          await qr.release();
        } catch {
          /* already released */
        }
      } finally {
        // never awaited: the limiter bounds its own Redis call, and an unreleased lease expires by itself
        void this.limiter.release(actor.id, leaseId);
      }
    };
    try {
      await qr.connect();
      await qr.startTransaction('REPEATABLE READ');
      await qr.query(
        `SET LOCAL statement_timeout = ${Math.floor(this.statementTimeoutMs)}`,
      );
      await qr.query(
        `SET LOCAL idle_in_transaction_session_timeout = ${Math.floor(this.idleInTransactionTimeoutMs)}`,
      );
      const q: Q = (sql, params) => qr.query(sql, params) as Promise<Row[]>;
      const count = await plan.count(q);
      if (count > max) {
        this.audit.warn({
          action: `admin.export.${plan.kind}`,
          outcome: 'denied',
          actorId: actor.id,
          resourceType: 'accounting_export',
          reason: 'too many rows',
          meta: { filters: plan.filters, rows: count, max },
        });
        throw tooMany(count, max);
      }
      const totals = await plan.totals(q);
      const first = await plan.page(q, null, this.pageSize);
      this.audit.info({
        action: `admin.export.${plan.kind}`,
        outcome: 'success',
        actorId: actor.id,
        resourceType: 'accounting_export',
        meta: {
          filters: plan.filters,
          rowCount: count,
          filename: plan.filename,
        },
      });
      return {
        filename: plan.filename,
        chunks: this.generate(
          plan,
          actor,
          q,
          count,
          totals,
          first,
          dispose,
          lease,
        ),
        dispose,
      };
    } catch (err) {
      await dispose();
      // statement timeout / killed session while opening: a clean, retryable 503, not a generic 500
      const e = err as { code?: string; driverError?: { code?: string } };
      const code = e.code ?? e.driverError?.code;
      if (code === '57014' || code === '57P01') {
        throw new DomainException(
          ErrorCode.EXPORT_TIMEOUT,
          'The export took too long to prepare. Narrow the filters or the date range and retry.',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw err;
    }
  }

  private async *generate(
    plan: ExportPlan,
    actor: Pick<AuthUser, 'id'>,
    q: Q,
    count: number,
    totals: Record<string, unknown>,
    first: { rows: Row[]; cursor: Row | null },
    dispose: () => Promise<void>,
    lease: { lost: boolean },
  ): AsyncGenerator<string> {
    let streamed = 0;
    try {
      yield CSV_BOM +
        csvRow(
          plan.headers,
          plan.headers.map(() => 'text' as CellKind),
        );
      let page = first;
      while (page.rows.length) {
        yield page.rows.map((r) => csvRow(plan.cells(r), plan.kinds)).join('');
        streamed += page.rows.length;
        // a lost lease whose slot could not be re-taken means other exports use the capacity: stop, do not exceed the cap
        if (lease.lost) throw new Error('export lease lost');
        page = await plan.page(q, page.cursor, this.pageSize);
      }
      if (streamed !== count)
        throw new Error(
          `export row count drifted inside its snapshot (${streamed} != ${count})`,
        );
      for (const line of plan.totalsLines(totals)) {
        yield csvRow(
          plan.headers.map((h) => line[h] ?? ''),
          plan.kinds,
        );
      }
      this.audit.info({
        action: `admin.export.${plan.kind}.completed`,
        outcome: 'success',
        actorId: actor.id,
        resourceType: 'accounting_export',
        meta: { filters: plan.filters, rowCount: streamed, totals },
      });
    } catch (err) {
      this.audit.error({
        action: `admin.export.${plan.kind}.failed`,
        outcome: 'failure',
        actorId: actor.id,
        resourceType: 'accounting_export',
        reason: 'export failed while streaming',
        meta: {
          filters: plan.filters,
          rowsSent: streamed,
          expectedRows: count,
        },
        err,
      });
      // the marker makes a truncated file obvious (it also lacks the TOTAL lines)
      yield `#ERROR,export failed after ${streamed} rows: this file is incomplete\r\n`;
      // then abort the response (the stream ends in error): a loader that ignores the marker sees a broken download
      throw new ExportAbortedError(streamed);
    } finally {
      await dispose();
    }
  }
}

function serialiseCaseFilter(f: RefundCaseFilter): Record<string, unknown> {
  return {
    ...f,
    from: f.from ? f.from.toISOString() : undefined,
    to: f.to ? f.to.toISOString() : undefined,
    minCents: f.minCents?.toString(),
    maxCents: f.maxCents?.toString(),
  };
}
