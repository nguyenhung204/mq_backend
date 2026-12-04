import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DomainException } from '../../common/errors/domain.exceptions';
import { ErrorCode } from '../../common/errors/error-codes';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { SystemSettingHistory } from './entities/system-setting-history.entity';
import { SystemSetting } from './entities/system-setting.entity';
import {
  isSettingKey,
  SETTING_DEFS,
  SETTING_KEYS,
  SettingKey,
  SettingValue,
  taxRateBps,
  validateSettingValue,
} from './settings.registry';

/** Cache lifetime. Writes invalidate the cache of the writing process at once. */
export const SETTINGS_CACHE_TTL_MS = 15_000;

export interface SettingView {
  key: SettingKey;
  value: SettingValue;
  default: SettingValue;
  /** True while no row is stored (value comes from the registry default). */
  isDefault: boolean;
  kind: 'int' | 'bool' | 'decimal';
  /** Bounds; null for an on/off setting. */
  min: number | null;
  max: number | null;
  nullable: boolean;
  description: string;
  nullMeaning: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface SettingUpdateResult {
  setting: SettingView;
  changed: boolean;
}

/** settings whose change can arm or disarm an automatic payout (C5): announced as `settings.changed` */
export const PAYOUT_ARMING_KEYS = new Set<string>(['dividendAutoCreditEnabled', 'dividendAutoCreditFromQuarter']);
export const SETTING_CHANGED_EVENT = 'settings.changed';
export interface SettingChangedEvent {
  key: string;
  oldValue: SettingValue;
  newValue: SettingValue;
  reason: string;
  actorId: string;
  actorEmail: string | null;
}

function settingNotFound(key: string): DomainException {
  return new DomainException(
    ErrorCode.SETTING_NOT_FOUND,
    `Unknown setting: ${key}`,
    HttpStatus.NOT_FOUND,
  );
}

@Injectable()
export class SettingsService {
  private cache: { at: number; rows: Map<string, SystemSetting> } | null = null;
  /** Bumped on every write so a read that started before it cannot re-arm the cache. */
  private generation = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
    /** optional: announces a change of the settings that arm a payout (`settings.changed`) */
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  /** Stored value of `key`, or the registry default when nothing is stored. */
  async get<T extends SettingValue = SettingValue>(key: SettingKey): Promise<T> {
    const rows = await this.loadRows();
    const row = rows.get(key);
    return (row ? (row.value as SettingValue) : SETTING_DEFS[key].default) as T;
  }

  /**
   * XX of rule R2: days a quarter stays editable after it ends. The client left
   * it unset, so null is read as 0 (the quarter locks at 00:01 of the next day).
   */
  async getDividendEditWindowDays(): Promise<number> {
    return (await this.get<number | null>('dividendEditWindowDays')) ?? 0;
  }

  /**
   * Value of `key` at the instant `at`, read from the append-only history (never the cache): the
   * newest change at or before `at`, or, when the first change came later, the value it replaced
   * (the registry default). A key that never changed has its current value.
   */
  async getAsOf(key: SettingKey, at: Date): Promise<SettingValue> {
    const rows: Array<{ old_value: unknown; new_value: unknown; at: Date }> = await this.dataSource.query(
      `SELECT old_value, new_value, at FROM system_settings_history WHERE key = $1 ORDER BY at, id`,
      [key],
    );
    if (rows.length === 0) return this.get(key);
    let value = rows[0].old_value as SettingValue;
    for (const r of rows) {
      if (new Date(r.at).getTime() <= at.getTime()) value = r.new_value as SettingValue;
      else break;
    }
    return value;
  }

  /** Instant of the newest off -> on change of an on/off setting, from the history; null if never turned on. */
  async lastEnabledAt(key: SettingKey): Promise<Date | null> {
    const [row]: Array<{ at: Date }> = await this.dataSource.query(
      `SELECT at FROM system_settings_history
        WHERE key = $1 AND new_value = 'true'::jsonb AND old_value IS DISTINCT FROM 'true'::jsonb
        ORDER BY at DESC LIMIT 1`,
      [key],
    );
    return row ? new Date(row.at) : null;
  }

  /**
   * C1-8: tax rate in basis points to take out of the dividend base; 0 while taxEnabled is off.
   * With `asOf` (a locked quarter: its lock instant) the settings are read as they were then, so a
   * later toggle never rewrites a closed quarter.
   */
  async getDividendTaxRateBps(asOf?: Date): Promise<number> {
    const enabledRaw = asOf ? await this.getAsOf('taxEnabled', asOf) : await this.get<boolean>('taxEnabled');
    const percentRaw = asOf ? await this.getAsOf('taxRatePercent', asOf) : await this.get<number>('taxRatePercent');
    return taxRateBps(enabledRaw === true, Number(percentRaw ?? 0));
  }

  async list(): Promise<SettingView[]> {
    const rows = await this.loadRows();
    return SETTING_KEYS.map((key) => this.view(key, rows.get(key)));
  }

  async getView(key: string): Promise<SettingView> {
    if (!isSettingKey(key)) throw settingNotFound(key);
    const rows = await this.loadRows();
    return this.view(key, rows.get(key));
  }

  /** Append-only change log of one key, newest first. */
  async history(key: string, limit = 50) {
    if (!isSettingKey(key)) throw settingNotFound(key);
    const take = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
    const rows = await this.dataSource.getRepository(SystemSettingHistory).find({
      where: { key },
      order: { at: 'DESC' },
      take,
    });
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      oldValue: r.oldValue as SettingValue,
      newValue: r.newValue as SettingValue,
      changedBy: r.changedBy,
      reason: r.reason,
      at: r.at.toISOString(),
    }));
  }

  async set(
    actor: AuthUser,
    key: string,
    value: unknown,
    reason: string,
  ): Promise<SettingUpdateResult> {
    if (!isSettingKey(key)) throw settingNotFound(key);
    const problem = validateSettingValue(key, value);
    if (problem) {
      throw new DomainException(
        ErrorCode.SETTING_INVALID,
        problem,
        HttpStatus.BAD_REQUEST,
      );
    }
    const next = value as SettingValue;

    const outcome = await this.dataSource.transaction(async (manager) => {
      // Serialises writers of the same key, including the very first write
      // (when there is no row yet to lock).
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `system_settings:${key}`,
      ]);
      const current = await manager.findOne(SystemSetting, { where: { key } });
      const old: SettingValue = current
        ? (current.value as SettingValue)
        : SETTING_DEFS[key].default;
      if (current && old === next) {
        return { changed: false, old, row: current };
      }
      const row = await manager.save(
        SystemSetting,
        Object.assign(current ?? new SystemSetting(), {
          key,
          value: next,
          updatedBy: actor.id,
        }),
      );
      await manager.insert(SystemSettingHistory, {
        key,
        oldValue: old as never,
        newValue: next as never,
        changedBy: actor.id,
        reason,
        // statement time inside the per-key advisory lock, not the transaction start: the commit order of
        // writers of one key equals the `at` order, so replaying the history (getAsOf) matches the stored value
        at: (() => 'clock_timestamp()') as never,
      });
      return { changed: true, old, row };
    });

    this.invalidate();

    if (outcome.changed) {
      this.audit.info({
        action: 'admin.settings.update',
        outcome: 'success',
        resourceType: 'system_setting',
        resourceId: key,
        reason,
        before: { value: outcome.old },
        after: { value: next },
      });
      if (PAYOUT_ARMING_KEYS.has(key)) {
        // announced AFTER the commit; a listener can never fail or undo the settings write
        try {
          await this.events?.emitAsync(SETTING_CHANGED_EVENT, {
            key,
            oldValue: outcome.old,
            newValue: next,
            reason,
            actorId: actor.id,
            actorEmail: actor.email ?? null,
          } satisfies SettingChangedEvent);
        } catch {
          /* best effort */
        }
      }
    }
    return { setting: this.view(key, outcome.row), changed: outcome.changed };
  }

  private view(key: SettingKey, row?: SystemSetting): SettingView {
    const def = SETTING_DEFS[key];
    return {
      key,
      value: row ? (row.value as SettingValue) : def.default,
      default: def.default,
      isDefault: !row,
      kind: def.kind,
      min: def.kind === 'bool' ? null : def.min,
      max: def.kind === 'bool' ? null : def.max,
      nullable: def.nullable,
      description: def.description,
      nullMeaning: 'nullMeaning' in def ? def.nullMeaning : null,
      updatedBy: row?.updatedBy ?? null,
      updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
    };
  }

  private async loadRows(): Promise<Map<string, SystemSetting>> {
    const t = Date.now();
    if (this.cache && t - this.cache.at < SETTINGS_CACHE_TTL_MS) {
      return this.cache.rows;
    }
    const gen = this.generation;
    const rows = await this.dataSource.getRepository(SystemSetting).find();
    const map = new Map(rows.map((r) => [r.key, r]));
    if (gen === this.generation) this.cache = { at: t, rows: map };
    return map;
  }

  private invalidate(): void {
    this.generation += 1;
    this.cache = null;
  }
}
