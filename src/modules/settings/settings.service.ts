import { HttpStatus, Injectable } from '@nestjs/common';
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

  /** C1-8: tax rate in basis points to take out of the dividend base; 0 while taxEnabled is off. */
  async getDividendTaxRateBps(): Promise<number> {
    const enabled = (await this.get<boolean>('taxEnabled')) === true;
    const percent = Number((await this.get<number>('taxRatePercent')) ?? 0);
    return taxRateBps(enabled, percent);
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
