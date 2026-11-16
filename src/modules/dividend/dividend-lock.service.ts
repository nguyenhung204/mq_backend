import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { buildWindowPeriods, quarterLockState, QuarterLockState } from './dividend-quarter';

/**
 * R8: is a dividend quarter locked? Reads the FULL history of
 * `dividendEditWindowDays` and its current value straight from the database
 * (no cache, no row limit), inside the caller's transaction when one is given,
 * so a lock decision is never based on a stale or truncated view.
 */
@Injectable()
export class DividendLockService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async state(
    quarter: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<QuarterLockState & { editWindowDays: number }> {
    const db = manager ?? this.dataSource;
    const current: Array<{ value: unknown }> = await db.query(
      `SELECT value FROM system_settings WHERE key = 'dividendEditWindowDays'`,
    );
    const editWindowDays = typeof current[0]?.value === 'number' ? current[0].value : 0;
    const history: Array<{ old_value: unknown; new_value: unknown; at: Date }> = await db.query(
      `SELECT old_value, new_value, at FROM system_settings_history
        WHERE key = 'dividendEditWindowDays' ORDER BY at`,
    );
    const periods = buildWindowPeriods(
      history.map((h) => ({
        oldValue: typeof h.old_value === 'number' ? h.old_value : null,
        newValue: typeof h.new_value === 'number' ? h.new_value : null,
        at: new Date(h.at),
      })),
      editWindowDays,
    );
    return { ...quarterLockState(quarter, now, periods), editWindowDays };
  }
}
