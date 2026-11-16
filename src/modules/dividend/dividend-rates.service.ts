import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { wallClockSettlement } from '../commission/settlement-time';
import { DEFAULT_DIVIDEND_RATE_BPS, RateRow, rateOn } from './dividend-calc';
import { dividendInvalid, dividendRateConflict } from './dividend.errors';

interface RateDbRow {
  id: string;
  seq: string;
  rate_bps: number;
  effective_date: string;
  reason: string;
  created_by: string | null;
  created_at: Date;
}

export interface RateView {
  id: string;
  rateBps: number;
  ratePercent: number;
  effectiveDate: string;
  reason: string;
  createdBy: string | null;
  createdAt: string;
  /** effective: already applies (or applied); upcoming: starts later; superseded: replaced by a later row for the same date */
  status: 'effective' | 'upcoming' | 'superseded';
  /** True for the single row that applies today. */
  current: boolean;
}

export const toRateRow = (r: RateDbRow): RateRow => ({
  id: r.id,
  seq: Number(r.seq),
  rateBps: r.rate_bps,
  effectiveDate: r.effective_date,
});

/** Asia/Taipei calendar day of `now` as YYYY-MM-DD. */
export function taipeiToday(now: Date): string {
  const { y, m, day } = wallClockSettlement(now);
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

@Injectable()
export class DividendRatesService {
  /** Test seam. */
  now: () => Date = () => new Date();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
  ) {}

  async loadRates(manager?: EntityManager): Promise<RateRow[]> {
    const rows: RateDbRow[] = await (manager ?? this.dataSource).query(
      `SELECT id, seq::text AS seq, rate_bps, effective_date::text AS effective_date, reason, created_by, created_at
         FROM dividend_rates`,
    );
    return rows.map(toRateRow);
  }

  async list() {
    const today = taipeiToday(this.now());
    const rows: RateDbRow[] = await this.dataSource.query(
      `SELECT id, seq::text AS seq, rate_bps, effective_date::text AS effective_date, reason, created_by, created_at
         FROM dividend_rates ORDER BY dividend_rates.effective_date DESC, dividend_rates.seq DESC`,
    );
    const rateRows = rows.map(toRateRow);
    const now = rateOn(today, rateRows);
    const newestPerDate = new Set<string>();
    const items: RateView[] = rows.map((r) => {
      const superseded = newestPerDate.has(r.effective_date);
      newestPerDate.add(r.effective_date);
      return {
        id: r.id,
        rateBps: r.rate_bps,
        ratePercent: r.rate_bps / 100,
        effectiveDate: r.effective_date,
        reason: r.reason,
        createdBy: r.created_by,
        createdAt: new Date(r.created_at).toISOString(),
        status: superseded ? 'superseded' : r.effective_date <= today ? 'effective' : 'upcoming',
        current: now.rateId === r.id,
      };
    });
    return {
      today,
      default: { rateBps: DEFAULT_DIVIDEND_RATE_BPS, ratePercent: DEFAULT_DIVIDEND_RATE_BPS / 100 },
      current: { rateBps: now.rateBps, ratePercent: now.rateBps / 100, rateId: now.rateId },
      items,
    };
  }

  async create(
    actor: AuthUser,
    input: { ratePercent: number; effectiveDate: string; reason: string },
  ): Promise<RateView> {
    const { ratePercent, effectiveDate, reason } = input;
    if (typeof ratePercent !== 'number' || !Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) {
      throw dividendInvalid('ratePercent must be between 0 and 100', { field: 'ratePercent' });
    }
    const rateBps = Math.round(ratePercent * 100);
    // exact: the percent must be the 2-decimal value of its own basis points (1e-9 or 0.001 are not)
    if (rateBps / 100 !== ratePercent) {
      throw dividendInvalid('ratePercent allows at most 2 decimals', { field: 'ratePercent' });
    }
    if (!isRealDate(effectiveDate)) {
      throw dividendInvalid('effectiveDate must be a real calendar date YYYY-MM-DD', { field: 'effectiveDate' });
    }

    const created = await this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['dividend_rates']);
      // "not in the past" is judged at write time, after the lock, in GMT+8
      const today = taipeiToday(this.now());
      if (effectiveDate < today) {
        throw dividendInvalid('The effective date cannot be in the past (Asia/Taipei)', {
          field: 'effectiveDate',
          today,
        });
      }
      // A date that already applies is part of history: replacing it would rewrite the past.
      const clash: Array<{ id: string }> = await manager.query(
        `SELECT id FROM dividend_rates WHERE effective_date = $1 AND effective_date <= $2 LIMIT 1`,
        [effectiveDate, today],
      );
      if (clash.length > 0) {
        throw dividendRateConflict(
          'A rate with this effective date is already in force; pick a later date',
          { effectiveDate },
        );
      }
      const rows: RateDbRow[] = await manager.query(
        `INSERT INTO dividend_rates (rate_bps, effective_date, reason, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, seq::text AS seq, rate_bps, effective_date::text AS effective_date, reason, created_by, created_at`,
        [rateBps, effectiveDate, reason, actor.id],
      );
      return { row: rows[0], today };
    });

    this.audit.info({
      action: 'admin.dividend.rate.create',
      outcome: 'success',
      resourceType: 'dividend_rate',
      resourceId: created.row.id,
      reason,
      after: { rateBps, effectiveDate },
    });
    return {
      id: created.row.id,
      rateBps,
      ratePercent: rateBps / 100,
      effectiveDate,
      reason,
      createdBy: actor.id,
      createdAt: new Date(created.row.created_at).toISOString(),
      status: effectiveDate <= created.today ? 'effective' : 'upcoming',
      current: effectiveDate === created.today,
    };
  }
}
