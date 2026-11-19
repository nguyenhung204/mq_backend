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
import { CellKind, CSV_BOM, csvRow, taipeiIso, utcIso } from './csv';

type Row = Record<string, unknown>;
type Q = (sql: string, params?: unknown[]) => Promise<Row[]>;

export const EXPORT_PAGE_SIZE = 1000;
export const DEFAULT_MAX_ROWS = 100_000;
export const MAX_RANGE_DAYS = 366;

/** A totals line: header -> cell. Everything not named is empty. */
export type TotalsLine = Record<string, string>;

export interface ExportPlan {
  kind: 'refund_cases' | 'commission_ledger' | 'wallet_transactions';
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
        'is_partial',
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
                  c.is_partial, c.shop_id, s.name AS shop_name, c.buyer_id, b.full_name AS buyer_name, b.email AS buyer_email,
                  e.seq, e.at AS event_at, e.kind, e.from_status, e.to_status, e.actor_role, e.actor_id, e.on_behalf_of, e.note, e.reference,
                  c.amount_cents::text AS amount_cents, c.currency, c.display_amount_cents::text AS display_cents, c.display_currency, c.fx_rate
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
        r.is_partial ? 'true' : 'false',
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

  /**
   * Movement of a commission ledger row (shared SQL, so the rows and the aggregates classify identically).
   * A reverse row is a REVERSAL (negative); an original row that was credited stays a CREDIT at its GROSS amount
   * even after a refund reduced it in place (the reduction is its REVERSAL row, never counted twice);
   * a held row is PENDING (no wallet movement); the rest are VOID (zero payout, or voided while held).
   */
  private static readonly MOVEMENT = `CASE
      WHEN cl.meta->>'reversal' = 'true' THEN 'REVERSAL'
      WHEN cl.status = 'CREDITED' OR cl.credited_at IS NOT NULL OR cl.wallet_tx_id IS NOT NULL THEN 'CREDIT'
      WHEN cl.status = 'PENDING' THEN 'PENDING'
      ELSE 'VOID' END`;
  private static readonly GROSS = `COALESCE(CASE WHEN cl.meta->'refund'->>'grossTwdCents' ~ '^[0-9]+$' THEN (cl.meta->'refund'->>'grossTwdCents')::bigint END, round(cl.payout_amount * 100)::bigint)`;
  private static readonly PTS = `CASE WHEN cl.meta->>'points' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN round((cl.meta->>'points')::numeric * 100)::bigint ELSE 0::bigint END`;
  private static readonly TWD_SIGNED = `CASE WHEN cl.meta->>'reversal' = 'true' THEN -round(cl.payout_amount * 100)::bigint ELSE ${AccountingExportService.GROSS} END`;
  private static readonly PTS_SIGNED = `CASE WHEN cl.meta->>'reversal' = 'true' THEN -(${AccountingExportService.PTS}) ELSE ${AccountingExportService.PTS} END`;

  commissionLedgerPlan(
    range: { from: Date; to: Date },
    opts: { type?: string; beneficiaryId?: string },
  ): ExportPlan {
    const where = () => {
      const params: unknown[] = [range.from, range.to];
      const w = ['cl.created_at >= $1', 'cl.created_at < $2'];
      if (opts.type) {
        params.push(opts.type);
        w.push(`cl.type = $${params.length}`);
      }
      if (opts.beneficiaryId) {
        params.push(opts.beneficiaryId);
        w.push(`cl.beneficiary_user_id = $${params.length}`);
      }
      return { sql: `WHERE ${w.join(' AND ')}`, params };
    };
    const FROM = `FROM commission_ledger cl LEFT JOIN orders o ON o.id = cl.source_order_id LEFT JOIN users u ON u.id = cl.beneficiary_user_id`;
    const M = AccountingExportService.MOVEMENT;
    return {
      kind: 'commission_ledger',
      filename: `commission-ledger_${this.stamp(range.from)}_${this.stamp(new Date(range.to.getTime() - 1))}.csv`,
      headers: [
        'movement_id',
        'created_taipei',
        'created_utc',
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
        'twd',
        'points',
        'current_twd',
        'wallet_tx_id',
        'original_ledger_id',
        'void_reason',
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
        'num',
        'num',
        'num',
        'num',
        'num',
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
          `SELECT ${M} AS movement, COUNT(*)::int AS n, COALESCE(SUM(${AccountingExportService.TWD_SIGNED}), 0)::text AS twd,
                  COALESCE(SUM(${AccountingExportService.PTS_SIGNED}), 0)::text AS pts
           ${FROM} ${w.sql} GROUP BY 1 ORDER BY 1`,
          w.params,
        );
        const by = Object.fromEntries(
          rows.map((r) => [
            String(r.movement),
            { rows: Number(r.n), twd: cents(r.twd), points: cents(r.pts) },
          ]),
        );
        const wallet = rows.filter(
          (r) => r.movement === 'CREDIT' || r.movement === 'REVERSAL',
        );
        return {
          rowCount: rows.reduce((a, r) => a + Number(r.n), 0),
          byMovement: by,
          /** CREDIT + REVERSAL: the part that moved wallets. PENDING / VOID rows are informational. */
          walletNet: {
            twd: centsToDecimal(
              wallet.reduce((a, r) => a + BigInt(String(r.twd)), 0n),
            ),
            points: centsToDecimal(
              wallet.reduce((a, r) => a + BigInt(String(r.pts)), 0n),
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
          sql += ` AND (cl.created_at, cl.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
        }
        params.push(size);
        const rows = await q(
          `SELECT cl.id, cl.created_at::text AS k, cl.created_at, ${M} AS movement, cl.type, cl.status, o.code AS order_code, cl.source_order_id,
                  cl.beneficiary_user_id, u.full_name AS beneficiary_name, u.email AS beneficiary_email, cl.period_year_month,
                  cl.rate_percent::text AS rate_percent, cl.base_amount::text AS base_amount,
                  (${AccountingExportService.TWD_SIGNED})::text AS twd_cents, (${AccountingExportService.PTS_SIGNED})::text AS pts_cents,
                  round(cl.payout_amount * 100)::bigint::text AS current_cents, cl.wallet_tx_id, cl.meta->>'originalLedgerId' AS original_id, cl.meta->>'voidReason' AS void_reason
           ${FROM} ${sql} ORDER BY cl.created_at, cl.id LIMIT $${params.length}`,
          params,
        );
        const last = rows[rows.length - 1];
        return { rows, cursor: last ? { k: last.k, id: last.id } : null };
      },
      cells: (r) => [
        str(r.id),
        taipeiIso(r.created_at as Date),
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
        cents(r.twd_cents),
        cents(r.pts_cents),
        cents(r.current_cents),
        str(r.wallet_tx_id),
        str(r.original_id),
        str(r.void_reason),
      ],
      totalsLines: (t) => {
        const by = t.byMovement as Record<
          string,
          { rows: number; twd: string; points: string }
        >;
        const lines: TotalsLine[] = Object.entries(by).map(([mv, v]) => ({
          movement_id: `TOTAL ${mv} rows=${v.rows}`,
          movement: mv,
          twd: v.twd,
          points: v.points,
        }));
        const net = t.walletNet as { twd: string; points: string };
        lines.push({
          movement_id: `TOTAL WALLET NET (CREDIT + REVERSAL) rows=${text(t.rowCount)}`,
          twd: net.twd,
          points: net.points,
        });
        return lines;
      },
    };
  }

  walletTransactionsPlan(
    range: { from: Date; to: Date },
    opts: { reason?: string; userId?: string },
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
      return { sql: `WHERE ${w.join(' AND ')}`, params };
    };
    const FROM = `FROM wallet_transactions wt LEFT JOIN users u ON u.id = wt.user_id`;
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
                  wt.counterparty_user_id, wt.ref_type, wt.ref_id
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

  /**
   * Refuses an oversize export (422) and audits the request BEFORE any byte is sent; the returned generator
   * yields the CSV (BOM + header, rows, totals lines) in one snapshot and audits the completion.
   */
  async open(
    plan: ExportPlan,
    actor: Pick<AuthUser, 'id'>,
  ): Promise<{ filename: string; chunks: AsyncGenerator<string> }> {
    const max = maxExportRows();
    const expected = await this.snapshot((q) => plan.count(q));
    if (expected > max) {
      this.audit.warn({
        action: `admin.export.${plan.kind}`,
        outcome: 'denied',
        actorId: actor.id,
        resourceType: 'accounting_export',
        reason: 'too many rows',
        meta: { filters: plan.filters, rows: expected, max },
      });
      throw tooMany(expected, max);
    }
    this.audit.info({
      action: `admin.export.${plan.kind}`,
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'accounting_export',
      meta: {
        filters: plan.filters,
        rowCount: expected,
        filename: plan.filename,
      },
    });
    return { filename: plan.filename, chunks: this.generate(plan, actor, max) };
  }

  private async *generate(
    plan: ExportPlan,
    actor: Pick<AuthUser, 'id'>,
    max: number,
  ): AsyncGenerator<string> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction('REPEATABLE READ');
      const q: Q = (sql, params) => qr.query(sql, params) as Promise<Row[]>;
      const count = await plan.count(q);
      if (count > max) throw tooMany(count, max);
      const totals = await plan.totals(q);
      yield CSV_BOM +
        csvRow(
          plan.headers,
          plan.headers.map(() => 'text' as CellKind),
        );
      let cursor: Row | null = null;
      let streamed = 0;
      for (;;) {
        const page: { rows: Row[]; cursor: Row | null } = await plan.page(
          q,
          cursor,
          this.pageSize,
        );
        if (!page.rows.length) break;
        yield page.rows.map((r) => csvRow(plan.cells(r), plan.kinds)).join('');
        streamed += page.rows.length;
        cursor = page.cursor;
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
    } finally {
      if (qr.isTransactionActive)
        await qr.rollbackTransaction().catch(() => undefined);
      await qr.release();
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
