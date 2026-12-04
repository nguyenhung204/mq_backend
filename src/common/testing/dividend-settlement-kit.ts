import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AppendOnlyTruncateGuard1724760000000 } from '../../database/migrations/1724760000000-AppendOnlyTruncateGuard';
import { DividendRates1724740000000 } from '../../database/migrations/1724740000000-DividendRates';
import { DividendSettlements1724830000000 } from '../../database/migrations/1724830000000-DividendSettlements';
import { DividendSlots1724750000000 } from '../../database/migrations/1724750000000-DividendSlots';
import { SystemSettings1724700000000 } from '../../database/migrations/1724700000000-SystemSettings';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../infra/logging/audit-log.repository';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { DividendArmingListener } from '../../modules/dividend/dividend-arming.listener';
import { SETTING_CHANGED_EVENT, SettingChangedEvent } from '../../modules/settings/settings.service';
import { DividendLockService } from '../../modules/dividend/dividend-lock.service';
import { DividendRatesService } from '../../modules/dividend/dividend-rates.service';
import { DividendReportService } from '../../modules/dividend/dividend-report.service';
import { DividendSettlementQueryService } from '../../modules/dividend/dividend-settlement-query.service';
import { DividendSettlementService } from '../../modules/dividend/dividend-settlement.service';
import { DividendSlotsService } from '../../modules/dividend/dividend-slots.service';
import { DividendSettlementItem } from '../../modules/dividend/entities/dividend-settlement-item.entity';
import { DividendSettlement } from '../../modules/dividend/entities/dividend-settlement.entity';
import { Order } from '../../modules/orders/entities/order.entity';
import { RmaRequest } from '../../modules/orders/entities/rma-request.entity';
import { SystemSettingHistory } from '../../modules/settings/entities/system-setting-history.entity';
import { SystemSetting } from '../../modules/settings/entities/system-setting.entity';
import { SettingsService } from '../../modules/settings/settings.service';
import { User } from '../../modules/users/entities/user.entity';
import { WalletTransaction } from '../../modules/wallet/entities/wallet-transaction.entity';
import { Wallet } from '../../modules/wallet/entities/wallet.entity';
import { WalletLedgerService } from '../../modules/wallet/wallet-ledger.service';
import { dropScratchDb, openScratchDb, scratchSchemaOf } from './scratch-db';

export const DIVIDEND_SETTLEMENT_ENTITIES = [
  Order,
  RmaRequest,
  User,
  Wallet,
  WalletTransaction,
  SystemSetting,
  SystemSettingHistory,
  AuditLog,
  DividendSettlement,
  DividendSettlementItem,
];

/** 1 TWD = FX USD and the point value, the same for a whole spec unless it changes them on purpose */
export const KIT_FX = 0.0312;
export const KIT_PEG = 0.99999;

export interface KitCtx {
  fx: { rate: number; calls: number; /** age source of the rate; null = one day before KIT_NOW */ asOf: Date | null };
  peg: { value: number };
  notify: { toUser: jest.Mock; toPayoutStaff: jest.Mock };
}

/** The settlement stack on one DataSource (one "instance"): real services, only fx / finance config / notification stubbed. */
export function buildSettlementStack(ds: DataSource, ctx: KitCtx) {
  const audit = new AuditLogger(
    { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
    new AuditLogRepository(ds.getRepository(AuditLog)),
    ds,
  );
  const events = new EventEmitter2();
  const settings = new SettingsService(ds, audit, events);
  const locks = new DividendLockService(ds);
  const rates = new DividendRatesService(ds, audit);
  const slots = new DividendSlotsService(ds, settings, locks, audit);
  const report = new DividendReportService(ds, locks, slots, rates, settings);
  const wallet = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
  const fx = {
    getLatestRates: async () => {
      ctx.fx.calls += 1;
      return { rates: { TWD: 1, USD: ctx.fx.rate }, asOf: (ctx.fx.asOf ?? new Date(KIT_NOW.getTime() - 86_400_000)).toISOString() };
    },
  };
  const finance = { getPointUsdValue: async () => ctx.peg.value };
  const service = new DividendSettlementService(ds, report, locks, wallet, fx as never, finance as never, ctx.notify as never, audit);
  const queries = new DividendSettlementQueryService(ds);
  const arming = new DividendArmingListener(service, audit);
  events.on(SETTING_CHANGED_EVENT, ((e: SettingChangedEvent) => arming.onSettingChanged(e)) as never);
  return { ds, audit, settings, events, arming, locks, rates, slots, report, wallet, service, queries };
}

export type SettlementStack = ReturnType<typeof buildSettlementStack>;

/** a fixed clock inside 2026Q4: 2026Q3 has ended and (window 0) is locked, 2026Q4 is current */
export const KIT_NOW = new Date('2026-11-15T03:00:00.000Z');
export const Q3 = '2026Q3';

/**
 * C5 test kit (real Postgres): the entity sync builds the schema (the dev-sync path), then the migrations of the settings, the
 * dividend tables and the C5 tables are applied on top, each twice (idempotence).
 */
export async function openDividendSettlementDb(base: string) {
  const ds = await openScratchDb(base, { entities: DIVIDEND_SETTLEMENT_ENTITIES, synchronize: true });
  const qr = ds.createQueryRunner();
  for (const m of [
    new SystemSettings1724700000000(),
    new DividendRates1724740000000(),
    new DividendSlots1724750000000(),
    new AppendOnlyTruncateGuard1724760000000(),
    new DividendSettlements1724830000000(),
  ]) {
    await m.up(qr);
    await m.up(qr);
  }
  await qr.release();

  const ctx: KitCtx = {
    fx: { rate: KIT_FX, calls: 0, asOf: null },
    peg: { value: KIT_PEG },
    notify: { toUser: jest.fn(async () => undefined), toPayoutStaff: jest.fn(async () => undefined) },
  };
  const stack = buildSettlementStack(ds, ctx);
  const clock = (s: SettlementStack) => {
    s.service.now = () => KIT_NOW;
    s.report.now = () => KIT_NOW;
    s.slots.now = () => KIT_NOW;
  };
  clock(stack);
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  /** a second "application instance": its own connections and services, same database and schema */
  const sibling = async (): Promise<SettlementStack & { close: () => Promise<void> }> => {
    const schema = scratchSchemaOf(ds)!;
    const sds = new DataSource({
      type: 'postgres',
      url: process.env.TEST_DB_URL as string,
      schema,
      extra: { max: 4, options: `-c search_path=${schema},public` },
      entities: DIVIDEND_SETTLEMENT_ENTITIES,
    });
    await sds.initialize();
    const s = buildSettlementStack(sds, ctx);
    clock(s);
    return { ...s, close: () => sds.destroy() };
  };

  const setSwitch = async (on: boolean | null) => {
    await ds.query(`DELETE FROM system_settings WHERE key = 'dividendAutoCreditEnabled'`);
    if (on !== null) await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendAutoCreditEnabled', $1::jsonb)`, [JSON.stringify(on)]);
  };
  /** dividendAutoCreditFromQuarter as its YYYYQ code (null = not set); the kit default is 20261 (2026 Q1) */
  const setFrom = async (code: number | null) => {
    await ds.query(`DELETE FROM system_settings WHERE key = 'dividendAutoCreditFromQuarter'`);
    if (code !== null) await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendAutoCreditFromQuarter', $1::jsonb)`, [JSON.stringify(code)]);
  };
  const setXX = async (days: number | null) => {
    await ds.query(`DELETE FROM system_settings WHERE key = 'dividendEditWindowDays'`);
    await ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER trg_system_settings_history_append_only`);
    await ds.query(`DELETE FROM system_settings_history WHERE key = 'dividendEditWindowDays'`);
    await ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER trg_system_settings_history_append_only`);
    if (days !== null) {
      await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendEditWindowDays', $1::jsonb)`, [JSON.stringify(days)]);
      await ds.query(
        `INSERT INTO system_settings_history (key, old_value, new_value, reason, at) VALUES ('dividendEditWindowDays', 'null'::jsonb, $1::jsonb, 'test', '2000-01-01T00:00:00Z')`,
        [JSON.stringify(days)],
      );
    }
  };

  const mkUser = async (n: number, status = 'ACTIVE', withWallet = true): Promise<string> => {
    const id = U(n);
    await ds.query(`INSERT INTO users (id, email, password_hash, roles, status) VALUES ($1, $2, 'x', 'BUYER', $3) ON CONFLICT DO NOTHING`, [id, `u${n}@example.com`, status]);
    if (withWallet) await ds.query(`INSERT INTO wallets (user_id, available_balance, frozen_balance, currency) VALUES ($1, 0, 0, 'PTS') ON CONFLICT DO NOTHING`, [id]);
    return id;
  };
  const addSlots = async (userId: string, slots: number, quarter = Q3) => {
    await ds.query(
      `INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by) VALUES ($1, $2, $3, 'SET', 'test', $4)`,
      [userId, quarter, slots, U(999)],
    );
  };
  /** an eligible DELIVERED order inside the quarter (2026Q3 by default): total whole TWD, no shipping */
  const mkOrder = async (total: string, o: { shipping?: string; status?: string; eligibleAt?: string; orderedAt?: string } = {}) => {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id,
      code: `R${id.slice(0, 8)}`,
      buyerId: U(1),
      shopId: U(2),
      status: o.status ?? 'DELIVERED',
      subtotal: total,
      shippingFee: o.shipping ?? '0.00',
      total,
      paymentMethod: 'OFF_PLATFORM',
      shippingAddress: { fullName: 'a' },
      salesEligibleAt: new Date(o.eligibleAt ?? '2026-08-10T04:00:00.000Z'),
      createdAt: new Date(o.orderedAt ?? o.eligibleAt ?? '2026-08-10T04:00:00.000Z'),
    } as never);
    return id;
  };
  const cleanSlate = async () => {
    for (const t of ['dividend_settlement_items', 'dividend_settlements']) {
      await ds.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
      await ds.query(`DELETE FROM ${t}`);
      await ds.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
    }
    await ds.query(`ALTER TABLE dividend_slot_entries DISABLE TRIGGER USER`);
    await ds.query(`DELETE FROM dividend_slot_entries`);
    await ds.query(`ALTER TABLE dividend_slot_entries ENABLE TRIGGER USER`);
    await ds.query('DELETE FROM wallet_transactions');
    await ds.query('DELETE FROM wallets');
    await ds.query('DELETE FROM rma_requests');
    await ds.query('DELETE FROM orders');
    await ds.query('DELETE FROM users');
    await ds.query('DELETE FROM audit_logs');
    await ds.query(`DELETE FROM system_settings WHERE key IN ('dividendAutoCreditEnabled', 'taxEnabled', 'taxRatePercent')`);
    await ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER trg_system_settings_history_append_only`);
    await ds.query(`DELETE FROM system_settings_history WHERE key IN ('taxEnabled', 'taxRatePercent', 'dividendAutoCreditEnabled', 'dividendAutoCreditFromQuarter')`);
    await ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER trg_system_settings_history_append_only`);
    await setXX(null);
    await setFrom(20261);
    ctx.fx.rate = KIT_FX;
    ctx.fx.calls = 0;
    ctx.fx.asOf = null;
    ctx.peg.value = KIT_PEG;
    ctx.notify.toUser.mockClear();
    ctx.notify.toPayoutStaff.mockClear();
    for (const s of [stack]) {
      s.service.afterCredit = null;
      s.service.beforeItem = null;
      s.service.now = () => KIT_NOW;
    }
  };
  const count = async (table: string) => Number((await ds.query(`SELECT COUNT(*)::int AS n FROM ${table}`))[0].n);
  /** audit rows are written fire-and-forget: wait (bounded) until `n` rows of `action` exist */
  const auditRows = async (action: string, n = 1): Promise<number> => {
    let c = 0;
    for (let i = 0; i < 200; i += 1) {
      c = Number((await ds.query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = $1`, [action]))[0].n);
      if (c >= n) return c;
      await new Promise((r) => setTimeout(r, 20));
    }
    return c;
  };

  return { ...stack, ctx, U, sibling, setSwitch, setFrom, setXX, mkUser, addSlots, mkOrder, cleanSlate, count, auditRows, close: () => dropScratchDb(ds, base) };
}

export type DividendSettlementKit = Awaited<ReturnType<typeof openDividendSettlementDb>>;
