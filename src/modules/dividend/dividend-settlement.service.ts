import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { isQuarterPeriodKey } from '../commission/settlement-time';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { FxService } from '../fx/fx.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { centsToDecimal } from '../orders/refund-cases/refund-case-money';
import { DividendLockService } from './dividend-lock.service';
import { currentQuarter, quartersBetween } from './dividend-quarter';
import { DividendReportService } from './dividend-report.service';
import { buildSnapshotItems, isBalanced, snapshotHash } from './dividend-settlement-calc';
import { fromQuarterCodeToKey, isValidFromQuarterCode } from './dividend-from-quarter';
import {
  dividendAutoCreditDisabled,
  dividendAutoCreditFromRequired,
  dividendFxRateUnusable,
  dividendQuarterBeforeStart,
  dividendInvalid,
  dividendQuarterNotLocked,
  dividendSettlementFailed,
} from './dividend.errors';
import { wholeText } from '../../common/money/money.util';

/** the one setting that arms the whole feature */
export const AUTO_CREDIT_SETTING = 'dividendAutoCreditEnabled';
/** the guard: first quarter the automatic credit may settle (YYYYQ code); empty = nothing is settled */
export const AUTO_CREDIT_FROM_SETTING = 'dividendAutoCreditFromQuarter';
export const ITEM_REF_TYPE = 'dividend_settlement_item';
const PAGE = 200;
/** consecutive failed runs of one item after which the admins are alerted (the settlement stays RUNNING, a fix can resume it) */
export const MAX_ITEM_ATTEMPTS = 5;
/** the fx rate used for the points conversion may be at most this old at the snapshot instant */
export const FX_MAX_AGE_DAYS = 7;
type ActorLike = { id: string | null; email?: string | null } | undefined;
/** audit actor: the signed-in user of the run route, or SYSTEM for the cron */
const actorOf = (a: ActorLike) => ({ actorId: a?.id ?? null, actorEmail: a?.email ?? 'SYSTEM' });
const INSERT_CHUNK = 1000;

/** Result of the arming check: OK, or why nothing may be written. */
export type Gate = 'OK' | 'DISABLED' | 'FROM_REQUIRED' | 'BEFORE_START';

export type SettlementOutcome =
  | 'DISABLED'
  /** switch on but dividendAutoCreditFromQuarter is not set */
  | 'FROM_REQUIRED'
  /** the quarter is earlier than dividendAutoCreditFromQuarter */
  | 'BEFORE_START'
  /** the fx rate is missing, invalid or stale: no snapshot is made */
  | 'FX_REFUSED'
  | 'NOT_LOCKED'
  | 'COMPLETED'
  | 'ALREADY_COMPLETED'
  /** switch turned off mid-run, or items another run still holds / that failed: the settlement stays RUNNING */
  | 'PARTIAL'
  | 'FAILED';

export interface SettlementRunResult {
  quarter: string;
  outcome: SettlementOutcome;
  settlementId: string | null;
  /** created by THIS call (false when it found an existing snapshot) */
  snapshotCreated: boolean;
  credited: number;
  skipped: number;
  /** items still PENDING when the call ended */
  pending: number;
  /** items whose transaction threw (they stay PENDING and are retried by the next run) */
  errors: number;
}

interface SettlementRow {
  id: string;
  quarter: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  pool_cents: string;
  remainder_cents: string;
  item_count: number;
}

type ItemResult = 'CREDITED' | 'SKIPPED' | 'GONE' | 'DISABLED' | 'HALTED';

const emptyResult = (quarter: string, outcome: SettlementOutcome): SettlementRunResult => ({
  quarter,
  outcome,
  settlementId: null,
  snapshotCreated: false,
  credited: 0,
  skipped: 0,
  pending: 0,
  errors: 0,
});

/**
 * C5: automatic dividend credit. For a LOCKED quarter the report is frozen ONCE into dividend_settlements / items (BigInt
 * TWD cents; points derived with the fx rate and peg captured at that moment), then every account is credited in its OWN
 * transaction: claim the PENDING item with a conditional UPDATE, credit the wallet through WalletLedgerService, set the wallet
 * transaction id. A crash anywhere rolls the whole account back, so a rerun neither pays twice nor skips an account.
 *
 * The switch is read straight from the database (never the 15 s settings cache) at the start and before every account.
 * While it is off NOTHING is written (no table, no audit row, no wallet transaction): INV-D1.
 */
@Injectable()
export class DividendSettlementService {
  /** Test seams. */
  now: () => Date = () => new Date();
  /** runs inside the account transaction after the wallet credit, before the item gets its wallet transaction id */
  afterCredit: ((itemId: string, em: EntityManager) => void | Promise<void>) | null = null;
  /** runs before an account transaction starts (switch-toggled-mid-run tests) */
  beforeItem: ((itemId: string) => void | Promise<void>) | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly report: DividendReportService,
    private readonly locks: DividendLockService,
    private readonly wallet: WalletLedgerService,
    private readonly fx: FxService,
    private readonly financeConfig: FinanceConfigService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async isEnabled(db: Pick<DataSource, 'query'> | EntityManager = this.dataSource): Promise<boolean> {
    const rows: Array<{ value: unknown }> = await db.query(`SELECT value FROM system_settings WHERE key = $1`, [AUTO_CREDIT_SETTING]);
    return rows[0]?.value === true;
  }

  /** The guard, straight from the database (never a cache): the switch AND the first quarter, and whether `quarter` may be settled. */
  async gate(db: Pick<DataSource, 'query'> | EntityManager = this.dataSource, quarter?: string): Promise<Gate> {
    const rows: Array<{ key: string; value: unknown }> = await db.query(`SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`, [
      [AUTO_CREDIT_SETTING, AUTO_CREDIT_FROM_SETTING],
    ]);
    if (rows.find((r) => r.key === AUTO_CREDIT_SETTING)?.value !== true) return 'DISABLED';
    const code = rows.find((r) => r.key === AUTO_CREDIT_FROM_SETTING)?.value;
    if (!isValidFromQuarterCode(code)) return 'FROM_REQUIRED';
    if (quarter && quarter < fromQuarterCodeToKey(code)) return 'BEFORE_START';
    return 'OK';
  }

  /** What the admin screen shows: the switch, the first quarter, and whether anything can be settled at all. */
  async autoCreditState() {
    const rows: Array<{ key: string; value: unknown }> = await this.dataSource.query(`SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`, [
      [AUTO_CREDIT_SETTING, AUTO_CREDIT_FROM_SETTING],
    ]);
    const enabled = rows.find((r) => r.key === AUTO_CREDIT_SETTING)?.value === true;
    const code = rows.find((r) => r.key === AUTO_CREDIT_FROM_SETTING)?.value;
    const valid = isValidFromQuarterCode(code);
    return {
      enabled,
      fromQuarter: valid ? fromQuarterCodeToKey(code) : null,
      fromQuarterCode: valid ? code : null,
      /** the job / run route can settle something: switch on AND first quarter set */
      armed: enabled && valid,
    };
  }

  /** Quarters the hourly job looks at, oldest first: from the later of (first quarter with a slot entry, dividendAutoCreditFromQuarter) to the current one, minus the finished ones. */
  async candidateQuarters(): Promise<string[]> {
    const [first]: Array<{ q: string | null }> = await this.dataSource.query(`SELECT MIN(quarter) AS q FROM dividend_slot_entries`);
    if (!first?.q) return [];
    const [fromRow]: Array<{ value: unknown }> = await this.dataSource.query(`SELECT value FROM system_settings WHERE key = $1`, [AUTO_CREDIT_FROM_SETTING]);
    if (!isValidFromQuarterCode(fromRow?.value)) return [];
    const fromKey = fromQuarterCodeToKey(fromRow.value);
    if (fromKey > first.q) first.q = fromKey;
    const done: Array<{ quarter: string }> = await this.dataSource.query(
      `SELECT quarter FROM dividend_settlements WHERE status IN ('COMPLETED', 'FAILED')`,
    );
    const skip = new Set(done.map((d) => d.quarter));
    const now = this.now();
    return quartersBetween(first.q, currentQuarter(now)).filter((q) => !skip.has(q));
  }

  /** The hourly job: every locked, unfinished quarter, oldest first. A failing quarter never stops the next ones. */
  async runAll(): Promise<SettlementRunResult[]> {
    if ((await this.gate()) !== 'OK') return [];
    const out: SettlementRunResult[] = [];
    for (const quarter of await this.candidateQuarters()) {
      if ((await this.gate(this.dataSource, quarter)) !== 'OK') break;
      try {
        const r = await this.runQuarter(quarter);
        if (r.outcome === 'DISABLED' || r.outcome === 'FROM_REQUIRED' || r.outcome === 'FX_REFUSED') break;
        if (r.outcome !== 'NOT_LOCKED' && r.outcome !== 'BEFORE_START') out.push(r);
      } catch (err) {
        this.audit.error({
          action: 'admin.dividend.settlement.run',
          outcome: 'failure',
          resourceType: 'dividend_settlement',
          resourceId: quarter,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return out;
  }

  /** Settle one quarter now (job, or the SUPER_ADMIN run route). Never throws for the expected refusals: see `outcome`. */
  async runQuarter(quarter: string, actor?: Pick<AuthUser, 'id' | 'email'>): Promise<SettlementRunResult> {
    if (!isQuarterPeriodKey(quarter)) throw dividendInvalid('quarter must look like 2026Q4', { field: 'quarter' });
    const g = await this.gate(this.dataSource, quarter);
    if (g !== 'OK') return emptyResult(quarter, g);
    const lock = await this.locks.state(quarter, this.now());
    if (!lock.locked) return emptyResult(quarter, 'NOT_LOCKED');

    let existing = await this.findSettlement(quarter);
    if (existing?.status === 'COMPLETED') return { ...emptyResult(quarter, 'ALREADY_COMPLETED'), settlementId: existing.id };
    if (existing?.status === 'FAILED') return { ...emptyResult(quarter, 'FAILED'), settlementId: existing.id };

    let snapshotCreated = false;
    if (!existing) {
      const made = await this.createSnapshot(quarter, lock.lockAt, actor);
      if (typeof made === 'string') return emptyResult(quarter, made);
      existing = made.row;
      snapshotCreated = made.created;
      if (existing.status === 'FAILED') return { ...emptyResult(quarter, 'FAILED'), settlementId: existing.id, snapshotCreated };
    }

    const result: SettlementRunResult = { ...emptyResult(quarter, 'PARTIAL'), settlementId: existing.id, snapshotCreated };
    // never credit into books that do not balance (a corrupted snapshot): FAILED, no further credit
    if (!(await this.reconcile(quarter)).balanced) {
      await this.failSettlement(quarter, 'items + remainder do not equal the pool before paying', actor);
      return { ...result, outcome: 'FAILED' };
    }

    const stuck = new Set<string>();
    let halted = false;
    for (;;) {
      const ids: Array<{ id: string }> = await this.dataSource.query(
        `SELECT id FROM dividend_settlement_items WHERE quarter = $1 AND status = 'PENDING' AND id <> ALL($2::uuid[]) ORDER BY id LIMIT ${PAGE}`,
        [quarter, [...stuck]],
      );
      if (ids.length === 0) break;
      for (const { id } of ids) {
        try {
          await this.beforeItem?.(id);
          const r = await this.payItem(id, actor);
          if (r === 'CREDITED') result.credited += 1;
          else if (r === 'SKIPPED') result.skipped += 1;
          else if (r === 'DISABLED' || r === 'HALTED') halted = true;
        } catch (err) {
          result.errors += 1;
          stuck.add(id);
          const message = err instanceof Error ? err.message : String(err);
          this.audit.warn({
            action: 'admin.dividend.settlement.item_failed',
            outcome: 'failure',
            ...actorOf(actor),
            resourceType: 'dividend_settlement_item',
            resourceId: id,
            reason: message,
            meta: { quarter },
          });
          await this.recordItemFailure(id, quarter, message, actor);
        }
        if (halted) break;
      }
      if (halted) break;
    }

    const [{ n }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS n FROM dividend_settlement_items WHERE quarter = $1 AND status = 'PENDING'`,
      [quarter],
    )) as Array<{ n: number }>;
    result.pending = n;
    if (n === 0 && !halted) {
      const done = await this.complete(quarter, actor);
      result.outcome = done;
    }
    if (actor || result.outcome === 'COMPLETED' || result.credited > 0 || result.skipped > 0 || snapshotCreated) {
      this.audit.info({
        action: 'admin.dividend.settlement.run',
        outcome: 'success',
        ...actorOf(actor),
        resourceType: 'dividend_settlement',
        resourceId: existing.id,
        meta: { trigger: actor ? 'manual' : 'job', ...result },
      });
    }
    return result;
  }

  private async findSettlement(quarter: string, db: Pick<DataSource, 'query'> | EntityManager = this.dataSource): Promise<SettlementRow | null> {
    const rows: SettlementRow[] = await db.query(
      `SELECT id, quarter, status, pool_cents::text AS pool_cents, remainder_cents::text AS remainder_cents, item_count
         FROM dividend_settlements WHERE quarter = $1`,
      [quarter],
    );
    return rows[0] ?? null;
  }

  /**
   * The ONE snapshot of a quarter: report -> BigInt cents -> settlement row + every item (PENDING) in one transaction under
   * a per-quarter advisory lock. Whoever loses the race re-reads the stored snapshot and never uses its own numbers.
   */
  private async createSnapshot(
    quarter: string,
    lockAt: Date,
    actor?: Pick<AuthUser, 'id' | 'email'>,
  ): Promise<{ row: SettlementRow; created: boolean } | Exclude<Gate, 'OK'> | 'FX_REFUSED'> {
    // the fx rate FIRST: an unusable rate refuses the snapshot before anything is computed or written
    let fxRate = Number.NaN;
    let fxAsOf = new Date(Number.NaN);
    try {
      const latest = await this.fx.getLatestRates();
      fxRate = Number(latest.rates.USD);
      fxAsOf = new Date(latest.asOf);
    } catch {
      /* missing rows: judged below */
    }
    const fxProblem = this.fxProblem(fxRate, fxAsOf);
    if (fxProblem) {
      await this.refuseFx(quarter, fxProblem, fxRate, fxAsOf, actor);
      return 'FX_REFUSED';
    }
    const rep = await this.report.report(quarter);
    if (rep.quarter !== quarter || rep.locked !== true) throw dividendQuarterNotLocked(quarter, lockAt);
    const pointUsdValue = await this.financeConfig.getPointUsdValue();
    if (!(pointUsdValue > 0)) throw new Error('Missing point value for the dividend snapshot');

    const poolCents = BigInt(rep.totals.poolCents);
    const remainderCents = BigInt(rep.remainder.cents);
    const items = buildSnapshotItems(rep.byAccount, fxRate, pointUsdValue);
    const balanced = isBalanced(poolCents, remainderCents, items.map((i) => i.amountTwdCents));
    const hash = snapshotHash({
      quarter,
      poolCents,
      remainderCents,
      taxBps: rep.tax.rateBps,
      rateIntervals: rep.byRateInterval,
      fxRate,
      pointUsdValue,
      items,
    });

    const made = await this.dataSource.transaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':dividend-settlement:' || $1))`, [quarter]);
      const g = await this.gate(em, quarter);
      if (g !== 'OK') return g;
      const again = await this.findSettlement(quarter, em);
      if (again) return { row: again, created: false };
      // a snapshot that does not balance is recorded as FAILED with no items: nothing can ever be credited from it
      const status = balanced ? 'RUNNING' : 'FAILED';
      const inserted: Array<{ id: string }> = await em.query(
        `INSERT INTO dividend_settlements (quarter, status, pool_cents, remainder_cents, total_slots, item_count, tax_bps, rate_intervals,
                                           fx_rate, point_usd_value, lock_at, snapshot_at, report_hash, finished_at, meta)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15::jsonb)
         ON CONFLICT (quarter) DO NOTHING RETURNING id`,
        [
          quarter,
          status,
          poolCents.toString(),
          remainderCents.toString(),
          rep.totals.totalSlots,
          balanced ? items.length : 0,
          rep.tax.rateBps,
          JSON.stringify(rep.byRateInterval),
          fxRate,
          pointUsdValue,
          lockAt,
          this.now(),
          hash,
          balanced ? null : this.now(),
          JSON.stringify(balanced ? { source: 'report' } : { source: 'report', failedReason: 'snapshot does not balance: items + remainder <> pool' }),
        ],
      );
      if (inserted.length === 0) return { row: (await this.findSettlement(quarter, em))!, created: false };
      if (balanced) {
        for (let i = 0; i < items.length; i += INSERT_CHUNK) {
          const chunk = items.slice(i, i + INSERT_CHUNK);
          await em.query(
            `INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points, status)
             SELECT $1, t.u, t.s, t.a::bigint, t.p::numeric, t.st
               FROM unnest($2::uuid[], $3::int[], $4::text[], $5::text[], $6::text[]) AS t(u, s, a, p, st)`,
            [
              quarter,
              chunk.map((c) => c.userId),
              chunk.map((c) => c.slots),
              chunk.map((c) => c.amountTwdCents.toString()),
              chunk.map((c) => c.points),
              chunk.map((c) => c.status),
            ],
          );
        }
      }
      return { row: (await this.findSettlement(quarter, em))!, created: true };
    });
    if (typeof made === 'string') return made;
    if (made.created) {
      this.audit.info({
        action: 'admin.dividend.settlement.start',
        outcome: 'success',
        ...actorOf(actor),
        resourceType: 'dividend_settlement',
        resourceId: made.row.id,
        meta: { quarter, poolCents: poolCents.toString(), remainderCents: remainderCents.toString(), items: items.length, fxRate, pointUsdValue, lockAt: lockAt.toISOString(), reportHash: hash },
      });
      if (!balanced) await this.alertFailed(made.row.id, quarter, 'snapshot does not balance: items + remainder <> pool', actor);
    }
    return made;
  }

  /** INV-D3 in BigInt: read the stored amounts back and compare. */
  async reconcile(quarter: string, db: Pick<DataSource, 'query'> | EntityManager = this.dataSource) {
    const [s]: Array<{ pool: string; remainder: string; sum_all: string; n_all: string; item_count: number; sum_paid: string; pending: string }> = await db.query(
      `SELECT s.pool_cents::text AS pool, s.remainder_cents::text AS remainder, s.item_count,
              COALESCE(SUM(i.amount_twd_cents), 0)::text AS sum_all,
              COALESCE(SUM(i.amount_twd_cents) FILTER (WHERE i.status = 'CREDITED'), 0)::text AS sum_paid,
              COUNT(i.id)::text AS n_all,
              COUNT(i.id) FILTER (WHERE i.status = 'PENDING')::text AS pending
         FROM dividend_settlements s LEFT JOIN dividend_settlement_items i ON i.quarter = s.quarter
        WHERE s.quarter = $1 GROUP BY s.id`,
      [quarter],
    );
    if (!s) return { balanced: false, paidCents: 0n, pending: 0 };
    const balanced =
      isBalanced(BigInt(s.pool), BigInt(s.remainder), [s.sum_all]) && Number(s.n_all) === s.item_count;
    return { balanced, paidCents: BigInt(s.sum_paid), pending: Number(s.pending) };
  }

  /**
   * One account, one transaction. Order matters: look at the user and lock the wallet row first (credit() would CREATE a missing
   * wallet), then claim the item with a conditional UPDATE (zero rows = somebody else already did it), then credit, then record
   * the wallet transaction id. Anything thrown rolls all of it back.
   */
  private async payItem(itemId: string, actor?: ActorLike): Promise<ItemResult> {
    const outcome = await this.dataSource.transaction(async (em): Promise<{ r: ItemResult; credited?: CreditedInfo }> => {
      // the switch AND the first quarter are re-read for every account: raising the first quarter past this one stops it at once
      if ((await this.gate(em)) !== 'OK') return { r: 'DISABLED' };
      const items: Array<{ id: string; quarter: string; user_id: string; amount: string; points: string; fx: number; peg: number; sstatus: string }> =
        await em.query(
          `SELECT i.id, i.quarter, i.user_id, i.amount_twd_cents::text AS amount, i.points::text AS points,
                  s.fx_rate AS fx, s.point_usd_value AS peg, s.status AS sstatus
             FROM dividend_settlement_items i JOIN dividend_settlements s ON s.quarter = i.quarter
            WHERE i.id = $1 AND i.status = 'PENDING'`,
          [itemId],
        );
      const item = items[0];
      if (!item) return { r: 'GONE' };
      if (item.sstatus !== 'RUNNING') return { r: 'HALTED' };
      if ((await this.gate(em, item.quarter)) !== 'OK') return { r: 'DISABLED' }; // raised first quarter: this quarter is now before it

      const users: Array<{ status: string }> = await em.query(`SELECT status FROM users WHERE id = $1`, [item.user_id]);
      const wallets: Array<{ id: string }> = await em.query(`SELECT id FROM wallets WHERE user_id = $1 FOR UPDATE`, [item.user_id]);
      const user = users[0];
      const skipReason = !user
        ? 'NO_USER'
        : user.status === 'DELETED'
          ? 'DELETED'
          : user.status === 'PENDING_ACTIVATION'
            ? 'PENDING_ACTIVATION'
            : wallets.length === 0
              ? 'NO_WALLET'
              : null;
      if (skipReason) {
        const [rows] = (await em.query(
          `UPDATE dividend_settlement_items i SET status = 'SKIPPED_NO_WALLET', meta = $2::jsonb, updated_at = now()
            WHERE i.id = $1 AND i.status = 'PENDING'
              AND EXISTS (SELECT 1 FROM dividend_settlements s WHERE s.quarter = i.quarter AND s.status = 'RUNNING') RETURNING i.id`,
          [itemId, JSON.stringify({ reason: skipReason })],
        )) as [Array<{ id: string }>, number];
        return rows.length === 1 ? { r: 'SKIPPED', credited: { skipReason, item } } : { r: 'GONE' };
      }

      const points = Number(item.points);
      if (!Number.isFinite(points) || points <= 0) throw new Error(`dividend item ${itemId} has no payable points`);
      const [claimed] = (await em.query(
        `UPDATE dividend_settlement_items i SET status = 'CREDITED', credited_at = now(), updated_at = now()
          WHERE i.id = $1 AND i.status = 'PENDING'
            AND EXISTS (SELECT 1 FROM dividend_settlements s WHERE s.quarter = i.quarter AND s.status = 'RUNNING') RETURNING i.id`,
        [itemId],
      )) as [Array<{ id: string }>, number];
      if (claimed.length !== 1) return { r: 'GONE' };

      const tx = await this.wallet.credit(
        {
          userId: item.user_id,
          amount: item.points,
          reason: WalletTxReason.DIVIDEND,
          refType: ITEM_REF_TYPE,
          refId: item.id,
          meta: {
            currency: 'PTS',
            quarter: item.quarter,
            payoutAmountTwd: Number(BigInt(item.amount)) / 100,
            amountTwdCents: item.amount,
            points,
            fxRateTwdUsd: item.fx,
            pointUsdValue: item.peg,
          },
        },
        em,
      );
      await this.afterCredit?.(itemId, em);
      const [linked] = (await em.query(
        `UPDATE dividend_settlement_items SET wallet_tx_id = $2, updated_at = now()
          WHERE id = $1 AND status = 'CREDITED' AND wallet_tx_id IS NULL RETURNING id`,
        [itemId, tx.id],
      )) as [Array<{ id: string }>, number];
      if (linked.length !== 1) throw new Error(`dividend item ${itemId} could not record its wallet transaction`);
      return { r: 'CREDITED', credited: { walletTxId: tx.id, item } };
    });

    // after the commit: audit and notification can never undo or block a payment
    if (outcome.r === 'CREDITED' && outcome.credited?.walletTxId) {
      const { item, walletTxId } = outcome.credited;
      this.audit.info({
        action: 'admin.dividend.settlement.item_credited',
        outcome: 'success',
        ...actorOf(actor),
        resourceType: 'dividend_settlement_item',
        resourceId: item.id,
        meta: { quarter: item.quarter, userId: item.user_id, amountTwdCents: item.amount, points: item.points, walletTxId },
      });
      try {
        await this.notify.toUser(
          item.user_id,
          'Dividend credited',
          `Your ${item.quarter} dividend of ${wholeText(centsToDecimal(item.amount))} TWD (${wholeText(item.points)} points) was credited to your wallet.`,
          NotificationType.DIVIDEND_CREDITED,
          { quarter: item.quarter, amountTwd: centsToDecimal(item.amount), points: item.points, itemId: item.id },
        );
      } catch {
        /* a notice that failed must not matter to the payment */
      }
    } else if (outcome.r === 'SKIPPED' && outcome.credited?.skipReason) {
      const { item, skipReason } = outcome.credited;
      this.audit.warn({
        action: 'admin.dividend.settlement.item_skipped',
        outcome: 'success',
        ...actorOf(actor),
        resourceType: 'dividend_settlement_item',
        resourceId: item.id,
        reason: skipReason,
        meta: { quarter: item.quarter, userId: item.user_id, amountTwdCents: item.amount },
      });
    }
    return outcome.r;
  }

  /** Every item is done: verify the books in BigInt, then COMPLETED (the trigger checks again) or FAILED. */
  private async complete(quarter: string, actor?: ActorLike): Promise<'COMPLETED' | 'FAILED' | 'PARTIAL' | 'ALREADY_COMPLETED'> {
    const res = await this.dataSource.transaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':dividend-settlement:' || $1))`, [quarter]);
      if ((await this.gate(em, quarter)) !== 'OK') return 'PARTIAL' as const;
      const [locked]: Array<{ id: string; status: string }> = await em.query(
        `SELECT id, status FROM dividend_settlements WHERE quarter = $1 FOR UPDATE`,
        [quarter],
      );
      if (!locked) return 'PARTIAL' as const;
      if (locked.status === 'COMPLETED') return 'ALREADY_COMPLETED' as const;
      if (locked.status === 'FAILED') return 'FAILED' as const;
      const rec = await this.reconcile(quarter, em);
      if (rec.pending > 0) return 'PARTIAL' as const;
      if (!rec.balanced) return 'FAILED' as const;
      const [rows] = (await em.query(
        `UPDATE dividend_settlements SET status = 'COMPLETED', paid_total_twd_cents = $2, finished_at = now(), updated_at = now()
          WHERE quarter = $1 AND status = 'RUNNING' RETURNING id`,
        [quarter, rec.paidCents.toString()],
      )) as [Array<{ id: string }>, number];
      return rows.length === 1 ? ('COMPLETED' as const) : ('PARTIAL' as const);
    });
    if (res === 'FAILED') await this.failSettlement(quarter, 'items + remainder do not equal the pool at completion', actor);
    if (res === 'COMPLETED') {
      const s = await this.findSettlement(quarter);
      const rec = await this.reconcile(quarter);
      this.audit.info({
        action: 'admin.dividend.settlement.completed',
        outcome: 'success',
        ...actorOf(actor),
        resourceType: 'dividend_settlement',
        resourceId: s?.id ?? quarter,
        meta: { quarter, paidTotalTwdCents: rec.paidCents.toString(), poolCents: s?.pool_cents, remainderCents: s?.remainder_cents },
      });
    }
    return res;
  }

  /** RUNNING -> FAILED (conditional, once), with an admin alert; no credit can follow (the claim needs RUNNING). */
  private async failSettlement(quarter: string, reason: string, actor?: ActorLike): Promise<void> {
    const rows = await this.dataSource.transaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':dividend-settlement:' || $1))`, [quarter]);
      const [r] = (await em.query(
        `UPDATE dividend_settlements SET status = 'FAILED', finished_at = now(), updated_at = now(),
                meta = COALESCE(meta, '{}'::jsonb) || $2::jsonb
          WHERE quarter = $1 AND status = 'RUNNING' RETURNING id`,
        [quarter, JSON.stringify({ failedReason: reason })],
      )) as [Array<{ id: string }>, number];
      return r;
    });
    if (rows.length === 1) await this.alertFailed(rows[0].id, quarter, reason, actor);
  }

  private async alertFailed(id: string, quarter: string, reason: string, actor?: ActorLike): Promise<void> {
    this.audit.error({
      action: 'admin.dividend.settlement.failed',
      outcome: 'failure',
      ...actorOf(actor),
      resourceType: 'dividend_settlement',
      resourceId: id,
      reason,
      meta: { quarter },
    });
    try {
      await this.notify.toPayoutStaff(
        'Dividend settlement failed',
        `The ${quarter} dividend settlement failed its reconciliation check (${reason}). No further credit is made; please review.`,
        NotificationType.DIVIDEND_SETTLEMENT_FAILED,
        { quarter },
      );
    } catch {
      /* the audit row above is the durable alert */
    }
  }

  /** Why the fx rate cannot be used, or null when it is fine: missing / invalid, or older than FX_MAX_AGE_DAYS at the snapshot instant. */
  private fxProblem(rate: number, asOf: Date): 'MISSING_OR_INVALID' | 'STALE' | null {
    if (!Number.isFinite(rate) || !(rate > 0)) return 'MISSING_OR_INVALID';
    if (Number.isNaN(asOf.getTime()) || asOf.getTime() <= 0) return 'MISSING_OR_INVALID'; // epoch 0 = no rate row at all
    if (this.now().getTime() - asOf.getTime() > FX_MAX_AGE_DAYS * 86_400_000) return 'STALE';
    return null;
  }

  /** The snapshot is refused: nothing is written; audit + admin alert once per quarter per Asia/Taipei day (the audit row is the dedupe key). */
  private async refuseFx(quarter: string, problem: string, rate: number, asOf: Date, actor?: ActorLike): Promise<void> {
    try {
      const dayStart = new Date(Math.floor((this.now().getTime() + 8 * 3_600_000) / 86_400_000) * 86_400_000 - 8 * 3_600_000);
      const seen: unknown[] = await this.dataSource.query(
        `SELECT 1 FROM audit_logs WHERE action = 'admin.dividend.settlement.fx_refused' AND resource_id = $1 AND ts >= $2 LIMIT 1`,
        [quarter, dayStart],
      );
      if (seen.length > 0) return;
      this.audit.error({
        action: 'admin.dividend.settlement.fx_refused',
        outcome: 'denied',
        ...actorOf(actor),
        resourceType: 'dividend_settlement',
        resourceId: quarter,
        reason: problem,
        meta: { quarter, rate: Number.isFinite(rate) ? rate : null, rateAsOf: Number.isNaN(asOf.getTime()) ? null : asOf.toISOString(), maxAgeDays: FX_MAX_AGE_DAYS },
      });
      await this.notify.toPayoutStaff(
        'Dividend settlement blocked',
        `The ${quarter} dividend cannot be settled: the TWD to USD rate is ${problem === 'STALE' ? `older than ${FX_MAX_AGE_DAYS} days` : 'missing or invalid'}. Set a fresh rate; the next hourly run retries.`,
        NotificationType.DIVIDEND_SETTLEMENT_BLOCKED,
        { quarter, reason: `FX_${problem}` },
      );
    } catch {
      /* the refusal itself (nothing written) is what matters; the alert is best effort */
    }
  }

  /** One more failed run for an item (persisted). At MAX_ITEM_ATTEMPTS the admins are alerted ONCE per settlement; the settlement stays RUNNING. */
  private async recordItemFailure(itemId: string, quarter: string, message: string, actor?: ActorLike): Promise<void> {
    try {
      const [rows] = (await this.dataSource.query(
        `UPDATE dividend_settlement_items SET attempts = attempts + 1, last_error = $2, last_attempt_at = now(), updated_at = now()
          WHERE id = $1 AND status = 'PENDING' RETURNING attempts`,
        [itemId, message.slice(0, 500)],
      )) as [Array<{ attempts: number }>, number];
      if (!rows[0] || rows[0].attempts < MAX_ITEM_ATTEMPTS) return;
      const [marked] = (await this.dataSource.query(
        `UPDATE dividend_settlements SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('stuckAlertedAt', now()::text, 'stuckItemId', $2::text), updated_at = now()
          WHERE quarter = $1 AND status = 'RUNNING' AND (meta->>'stuckAlertedAt') IS NULL RETURNING id`,
        [quarter, itemId],
      )) as [Array<{ id: string }>, number];
      if (marked.length !== 1) return;
      this.audit.error({
        action: 'admin.dividend.settlement.blocked',
        outcome: 'failure',
        ...actorOf(actor),
        resourceType: 'dividend_settlement',
        resourceId: marked[0].id,
        reason: message,
        meta: { quarter, itemId, attempts: rows[0].attempts },
      });
      await this.notify.toPayoutStaff(
        'Dividend settlement blocked',
        `An account of the ${quarter} dividend failed ${rows[0].attempts} runs in a row (${message}). The settlement stays RUNNING and is retried every hour; it resumes once the cause is fixed.`,
        NotificationType.DIVIDEND_SETTLEMENT_BLOCKED,
        { quarter, reason: 'ITEM_STUCK', itemId },
      );
    } catch {
      /* bookkeeping must never fail the run */
    }
  }

  /** Quarters a switch-on would settle right now: candidates that are already locked. */
  async eligibleQuarters(): Promise<string[]> {
    const out: string[] = [];
    for (const q of await this.candidateQuarters()) {
      if ((await this.locks.state(q, this.now())).locked) out.push(q);
    }
    return out;
  }

  private async auditManualRefusal(quarter: string, actor: ActorLike, code: string, extra: Record<string, unknown> = {}): Promise<void> {
    this.audit.warn({
      action: 'admin.dividend.settlement.run',
      outcome: 'denied',
      ...actorOf(actor),
      resourceType: 'dividend_settlement',
      resourceId: quarter,
      reason: code,
      meta: { quarter, trigger: 'manual', ...extra },
    });
  }

  private refuseGate(g: Gate | SettlementOutcome, quarter: string, state: { fromQuarter: string | null }): void {
    if (g === 'DISABLED') throw dividendAutoCreditDisabled();
    if (g === 'FROM_REQUIRED') throw dividendAutoCreditFromRequired();
    if (g === 'BEFORE_START') throw dividendQuarterBeforeStart(quarter, state.fromQuarter ?? '?');
  }

  /**
   * The run route: the same run, but every refusal is an HTTP error (409 switch off / first quarter missing / quarter before it / not
   * locked / fx unusable / settlement FAILED). A refused or no-op manual run leaves an audit row, except while the switch is OFF
   * (INV-D1: nothing at all is persisted then; only an ordinary log line).
   */
  async runQuarterStrict(quarter: string, actor: Pick<AuthUser, 'id' | 'email'>): Promise<SettlementRunResult> {
    if (!isQuarterPeriodKey(quarter)) throw dividendInvalid('quarter must look like 2026Q4', { field: 'quarter' });
    const g = await this.gate(this.dataSource, quarter);
    if (g !== 'OK') {
      const state = await this.autoCreditState();
      if (g === 'DISABLED') {
        this.audit.warn({ action: 'dividend.settlement.run_refused', outcome: 'denied', ...actorOf(actor), resourceId: quarter, reason: 'DISABLED' });
      } else {
        await this.auditManualRefusal(quarter, actor, g === 'FROM_REQUIRED' ? 'DIVIDEND_AUTO_CREDIT_FROM_REQUIRED' : 'DIVIDEND_QUARTER_BEFORE_START', { fromQuarter: state.fromQuarter });
      }
      this.refuseGate(g, quarter, state);
    }
    const lock = await this.locks.state(quarter, this.now());
    if (!lock.locked) {
      await this.auditManualRefusal(quarter, actor, 'DIVIDEND_QUARTER_NOT_LOCKED', { lockAt: lock.lockAt.toISOString() });
      throw dividendQuarterNotLocked(quarter, lock.lockAt);
    }
    const result = await this.runQuarter(quarter, actor);
    if (result.outcome === 'ALREADY_COMPLETED') {
      this.audit.info({ action: 'admin.dividend.settlement.run', outcome: 'success', ...actorOf(actor), resourceType: 'dividend_settlement', resourceId: result.settlementId ?? quarter, meta: { trigger: 'manual', ...result } });
    }
    if (result.outcome === 'FX_REFUSED') {
      await this.auditManualRefusal(quarter, actor, 'DIVIDEND_FX_RATE_UNUSABLE');
      throw dividendFxRateUnusable();
    }
    if (result.outcome === 'DISABLED' || result.outcome === 'FROM_REQUIRED' || result.outcome === 'BEFORE_START') {
      await this.auditManualRefusal(quarter, actor, `GATE_${result.outcome}`);
      this.refuseGate(result.outcome, quarter, await this.autoCreditState());
    }
    if (result.outcome === 'FAILED') {
      await this.auditManualRefusal(quarter, actor, 'DIVIDEND_SETTLEMENT_FAILED');
      throw dividendSettlementFailed(quarter);
    }
    return result;
  }
}

interface CreditedInfo {
  walletTxId?: string;
  skipReason?: string;
  item: { id: string; quarter: string; user_id: string; amount: string; points: string };
}
