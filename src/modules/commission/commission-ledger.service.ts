import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import { EntityManager, In, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  isCommissionPayoutHeld,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { RmaStatus } from '../../common/constants/rma-status';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import {
  CommissionAlreadyCreditedException,
} from '../../common/errors/domain.exceptions';
import { isUniqueViolationOn } from '../../common/db/unique-violation';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { Order } from '../orders/entities/order.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { monthRangeSettlement,
  isQuarterPeriodKey,
  periodKeyForInstant,
  quarterRangeSettlement,
  wallClockSettlement,
} from './settlement-time';
import { fromCents, toCents } from './refund-reversal-math';
import { toDecimalParts } from './money-alloc';
import { keptSubtotalSql } from './loyalty-bonus';

export interface CreateCommissionInput {
  type: CommissionType;
  beneficiaryUserId: string;
  beneficiaryRank: number;
  payoutAmount: number | string;
  baseAmount: number | string;
  ratePercent: number | string;
  idempotencyKey: string;
  sourceOrderId?: string | null;
  sourceBuyerId?: string | null;
  branchRootUserId?: string | null;
  periodYearMonth?: string | null;
  meta?: Record<string, unknown> | null;
  /** Whole TWD to pay when it is not floor(payoutAmount) (GLOBAL: everybody gets the same floor(pool / n)). */
  payableTwd?: number;
}

/**
 * MQ-03: what was cut off a bonus and stays with the company. TWD: payoutAmount (formula) = paid + diffTwdCents.
 * Points: the part of a point lost when the paid TWD is converted (hundredths of a point).
 */
export interface RoundingMeta {
  formulaTwdCents: number;
  diffTwdCents: number;
}

/** meta.voidReason of a bonus that is worth less than one point: nothing is paid, all of it is a rounding difference. */
export const BELOW_ONE_POINT = 'below_one_point';

/** Error text without ids/numbers, so variable data cannot defeat the dedupe. */
function normalizeErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\d+/g, '#')
    .slice(0, 200);
}

interface ReversalShortfall {
  ledgerId: string;
  beneficiaryUserId: string;
  points: number | null;
  reason: string;
  attempts: number;
  /** First time parked, or parked for a different reason than before. */
  changed: boolean;
}

/** Cumulative refund of ONE order and the row's share of it (C1-1). */
export interface RefundTarget {
  orderId: string;
  refundedCents: bigint;
  totalCents: bigint;
  /** The row's share of the order as shareNum / shareDen (1/1: the whole row belongs to the order). */
  shareNum: bigint;
  shareDen: bigint;
  /** Triggering RMA, for audit only (the target itself is state based). */
  rmaId?: string;
}

/** Legacy "100%" target for reverseBySourceOrderIdempotent (specs only, no production caller): 1.00 of 1.00. */
const fullRefundTarget = (orderId: string): RefundTarget => ({
  orderId,
  refundedCents: 100n,
  totalCents: 100n,
  shareNum: 1n,
  shareDen: 1n,
});

interface RefundContext {
  orderId: string;
  buyerId: string;
  subtotalCents: bigint;
  /** Instant that fixes the month / quarter the order was counted in (null = unknown). */
  attributionAt: Date | null;
  /** When a FULL refund completed (null while only partly refunded). */
  refundedAt: Date | null;
  /** Period-job runs that counted this order: run id -> subtotal cents as counted (commission_base_orders). */
  baseRuns: Map<string, bigint>;
  target: RefundTarget;
}

/** Per (row, order) reversal state kept in ledger meta.refund.byOrder. */
interface OrderRefundState {
  /** refunded cents of the order already applied to this row */
  applied: number;
  /** TWD cents reduced from the row for this order */
  reducedTwd: number;
  /** part of reducedTwd that was cut while the row was still held (before credit) */
  rac: number;
  /** points (hundredths) debited from the wallet for this order */
  debitedPts: number;
  /** the order's part of the row's base (cents), set once the order is refunded in full */
  sn?: number;
}

interface RefundMeta {
  grossTwdCents: number;
  credited?: boolean;
  /** TWD cut while held, all orders, fixed at the first credited-phase step */
  racTotal?: number;
  byOrder: Record<string, OrderRefundState>;
}

function readRefundMeta(raw: unknown, row: CommissionLedger): RefundMeta {
  const r = (raw ?? null) as RefundMeta | null;
  if (r && typeof r.grossTwdCents === 'number' && r.byOrder) return r;
  return { grossTwdCents: Number(toCents(row.payoutAmount)), byOrder: {} };
}

interface PeriodGroup {
  anchorId: string;
  type: CommissionType;
  beneficiaryUserId: string;
  runId: string;
}

/** TEAM / GLOBAL rows with a stored base and formula value are settled per receiver (reconcileGroup), not per line. */
const isPeriodBonus = (row: CommissionLedger): boolean =>
  (row.type === CommissionType.TEAM || row.type === CommissionType.GLOBAL) &&
  typeof row.meta?.baseRunId === 'string' &&
  typeof (row.meta?.rounding as RoundingMeta | undefined)?.formulaTwdCents === 'number';

/** fixed-point scale for the refunded parts of a base */
const SCALE = 1_000_000_000n;
const divRound = (a: bigint, b: bigint): bigint => (a * 2n + b) / (b * 2n);

interface ReversalStep {
  ledgerId: string;
  orderId: string;
  type: CommissionType;
  rmaId?: string;
  refundedCents: number;
  totalCents: number;
  share: string;
  pointsReversed: number;
  twdReduced: number;
  wasPending: boolean;
  full: boolean;
}

@Injectable()
export class CommissionLedgerService {
  constructor(
    @InjectRepository(CommissionLedger)
    private readonly ledger: Repository<CommissionLedger>,
    private readonly walletLedger: WalletLedgerService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async creditIdempotent(input: CreateCommissionInput): Promise<CommissionLedger> {
    const existing = await this.ledger.findOne({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return this.alreadyWritten(existing);
    try {
      return await this.creditNew(input);
    } catch (err) {
      // BUG-018: two writers (event and the retry cron) read "no row" at the same time; the one that loses the insert
      // gets the other one's row, as if it had come second (the failed transaction has been rolled back by now)
      if (!isUniqueViolationOn(err, 'commission_ledger', 'idempotency_key')) throw err;
      const winner = await this.ledger.findOne({ where: { idempotencyKey: input.idempotencyKey } });
      if (!winner) throw err;
      return this.alreadyWritten(winner);
    }
  }

  private async alreadyWritten(existing: CommissionLedger): Promise<CommissionLedger> {
    if (
      existing.status === CommissionLedgerStatus.CREDITED ||
      existing.status === CommissionLedgerStatus.PENDING ||
      existing.meta?.voidReason === BELOW_ONE_POINT
    ) {
      // a crash (or a failed best-effort UPDATE) between the first commit and its re-queue is repaired
      // when the job runs again: the re-queue is idempotent
      await this.recheckRefundsFor(existing);
      return existing;
    }
    throw new CommissionAlreadyCreditedException();
  }

  private async creditNew(input: CreateCommissionInput): Promise<CommissionLedger> {
    const formulaTwd = Number(input.payoutAmount);
    if (!(formulaTwd > 0)) {
      const row = this.ledger.create({
        type: input.type,
        beneficiaryUserId: input.beneficiaryUserId,
        beneficiaryRank: input.beneficiaryRank,
        sourceOrderId: input.sourceOrderId ?? null,
        sourceBuyerId: input.sourceBuyerId ?? null,
        branchRootUserId: input.branchRootUserId ?? null,
        periodYearMonth: input.periodYearMonth ?? null,
        baseAmount: Number(input.baseAmount).toFixed(2),
        ratePercent: Number(input.ratePercent).toFixed(4),
        payoutAmount: '0.00',
        status: CommissionLedgerStatus.VOID,
        walletTxId: null,
        idempotencyKey: input.idempotencyKey,
        meta: input.meta ?? null,
        creditedAt: null,
      });
      return this.ledger.save(row);
    }

    // MQ-03: truncate to whole TWD (1 point = 1 TWD); the cut-off part is recorded on the row.
    const formulaCents = Number(toCents(formulaTwd));
    const wholeTwd = input.payableTwd ?? Math.floor(formulaCents / 100);
    const amountTwd = wholeTwd;
    const points = wholeTwd;
    const nothingToPay = points === 0;
    const rounding: RoundingMeta = {
      formulaTwdCents: formulaCents,
      diffTwdCents: formulaCents - amountTwd * 100,
    };
    const hold = isCommissionPayoutHeld();
    const meta = {
      ...(input.meta ?? {}),
      points,
      currency: 'PTS',
      payoutAmountTwd: amountTwd,
      rounding,
      payoutHold: hold,
    };

    if (nothingToPay) {
      // the wallet cannot hold part of a point: keep the line (idempotency and the difference report) but move no money
      const empty = await this.ledger.save(
        this.ledger.create({
          type: input.type,
          beneficiaryUserId: input.beneficiaryUserId,
          beneficiaryRank: input.beneficiaryRank,
          sourceOrderId: input.sourceOrderId ?? null,
          sourceBuyerId: input.sourceBuyerId ?? null,
          branchRootUserId: input.branchRootUserId ?? null,
          periodYearMonth: input.periodYearMonth ?? null,
          baseAmount: Number(input.baseAmount).toFixed(2),
          ratePercent: Number(input.ratePercent).toFixed(4),
          payoutAmount: '0.00',
          status: CommissionLedgerStatus.VOID,
          walletTxId: null,
          idempotencyKey: input.idempotencyKey,
          meta: { ...meta, payoutHold: false, voidReason: BELOW_ONE_POINT },
          creditedAt: null,
        }),
      );
      // it still carries part of the base: an order of it refunded before this line existed changes what the others keep
      await this.recheckRefundsFor(empty);
      return empty;
    }

    if (hold) {
      const pending = await this.ledger.save(
        this.ledger.create({
          type: input.type,
          beneficiaryUserId: input.beneficiaryUserId,
          beneficiaryRank: input.beneficiaryRank,
          sourceOrderId: input.sourceOrderId ?? null,
          sourceBuyerId: input.sourceBuyerId ?? null,
          branchRootUserId: input.branchRootUserId ?? null,
          periodYearMonth: input.periodYearMonth ?? null,
          baseAmount: Number(input.baseAmount).toFixed(2),
          ratePercent: Number(input.ratePercent).toFixed(4),
          // Ledger keeps TWD commission; wallet credits POINTS (see meta).
          payoutAmount: amountTwd.toFixed(2),
          status: CommissionLedgerStatus.PENDING,
          walletTxId: null,
          idempotencyKey: input.idempotencyKey,
          meta,
          creditedAt: null,
        }),
      );
      this.audit.info({
        action: `commission.${input.type.toLowerCase()}.hold`,
        outcome: 'success',
        resourceType: 'commission_ledger',
        resourceId: pending.id,
        meta: {
          beneficiaryUserId: pending.beneficiaryUserId,
          amount: pending.payoutAmount,
          points,
          reason: 'COMMISSION_PAYOUT_HOLD',
          idempotencyKey: pending.idempotencyKey,
        },
      });
      await this.recheckRefundsFor(pending);
      return pending;
    }

    const saved = await this.ledger.manager.transaction(async (em) => {
      const row = em.getRepository(CommissionLedger).create({
        type: input.type,
        beneficiaryUserId: input.beneficiaryUserId,
        beneficiaryRank: input.beneficiaryRank,
        sourceOrderId: input.sourceOrderId ?? null,
        sourceBuyerId: input.sourceBuyerId ?? null,
        branchRootUserId: input.branchRootUserId ?? null,
        periodYearMonth: input.periodYearMonth ?? null,
        baseAmount: Number(input.baseAmount).toFixed(2),
        ratePercent: Number(input.ratePercent).toFixed(4),
        payoutAmount: amountTwd.toFixed(2),
        status: CommissionLedgerStatus.PENDING,
        walletTxId: null,
        idempotencyKey: input.idempotencyKey,
        meta,
        creditedAt: null,
      });
      const pending = await em.getRepository(CommissionLedger).save(row);

      const reason = this.walletReasonFor(input.type);

      // Wallet stores POINTS (numeric amount); meta.currency = PTS.
      const tx = await this.walletLedger.credit(
        {
          userId: input.beneficiaryUserId,
          amount: points.toFixed(2),
          reason,
          refType: 'commission_ledger',
          refId: pending.id,
          meta: {
            type: input.type,
            idempotencyKey: input.idempotencyKey,
            currency: 'PTS',
            payoutAmountTwd: amountTwd,
            points,
          },
        },
        em,
      );

      pending.status = CommissionLedgerStatus.CREDITED;
      pending.walletTxId = tx.id;
      // the instant of the wallet transaction itself (DB clock), so the commission and wallet exports date a credit alike
      pending.creditedAt = tx.createdAt ?? new Date();
      return em.getRepository(CommissionLedger).save(pending);
    });

    this.audit.info({
      action: `commission.${input.type.toLowerCase()}.credit`,
      outcome: 'success',
      resourceType: 'commission_ledger',
      resourceId: saved.id,
      meta: {
        beneficiaryUserId: saved.beneficiaryUserId,
        amount: saved.payoutAmount,
        points,
        type: saved.type,
        idempotencyKey: saved.idempotencyKey,
        sourceOrderId: saved.sourceOrderId,
        periodYearMonth: saved.periodYearMonth,
      },
    });

    await this.notify.toUser(
      saved.beneficiaryUserId,
      this.titleFor(input.type),
      this.bodyFor(saved, points),
      this.notificationTypeFor(input.type),
      { ledgerId: saved.id, amount: String(points) },
    );

    await this.recheckRefundsFor(saved);
    return saved;
  }

  /**
   * C1-1: a commission row is created AFTER the orders it includes may already have been (partly)
   * refunded (REFERRAL: eligibility after the 7-day window; TEAM / GLOBAL: the period job): the
   * refund-time reconcile found no row and advanced the order's applied marker. Put the marker of every refunded order this row covers back to 0 so
   * the hourly sweep reconciles them against the new row (reconcile is idempotent per (row, order),
   * rows that do not include an order are skipped by shareOf). Best effort: a failure only delays
   * the clawback until the next trigger and is audited. The period jobs themselves are unchanged.
   */
  private async recheckRefundsFor(row: CommissionLedger): Promise<void> {
    try {
      const q = this.ledger.manager;
      if (row.sourceOrderId) {
        // any commission tied to an order (REFERRAL): the refund-time reconcile may have found no
        // row yet and advanced the marker, so re-queue the order (the credit hook is only a fast path)
        await q.query(
          `UPDATE orders SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL
            WHERE id = $1 AND commission_refund_applied_cents > 0`,
          [row.sourceOrderId],
        );
      }
      if (row.type === CommissionType.LOYALTY && Array.isArray(row.meta?.chainMonths)) {
        // MQ-08: the buyer's refunded orders of the 12 months
        await q.query(
          `UPDATE orders o SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL
            WHERE o.buyer_id = $1 AND o.commission_refund_applied_cents > 0
              AND to_char(timezone('Asia/Taipei', COALESCE(o.sales_eligible_at, o.sales_eligible_before_refund_at)), 'YYYY-MM') = ANY($2)`,
          [row.beneficiaryUserId, row.meta.chainMonths],
        );
        return;
      }
      if (row.type !== CommissionType.TEAM && row.type !== CommissionType.GLOBAL) return;
      const runId = typeof row.meta?.baseRunId === 'string' ? row.meta.baseRunId : null;
      if (runId) {
        // the orders this row's run counted (exact), refunded ones only
        await q.query(
          `UPDATE orders o SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL
            WHERE o.commission_refund_applied_cents > 0
              AND o.id IN (SELECT b.order_id FROM commission_base_orders b WHERE b.run_id = $1::uuid)
              AND ($2::uuid IS NULL OR o.buyer_id = $2::uuid)`,
          [runId, row.type === CommissionType.TEAM ? row.branchRootUserId : null],
        );
        return;
      }
      const attr = `COALESCE(o.sales_eligible_at, o.sales_eligible_before_refund_at)`;
      if (row.type === CommissionType.TEAM && row.branchRootUserId && row.periodYearMonth) {
        await q.query(
          `UPDATE orders o SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL
            WHERE o.buyer_id = $1 AND o.commission_refund_applied_cents > 0
              AND to_char(timezone('Asia/Taipei', ${attr}), 'YYYY-MM') = $2`,
          [row.branchRootUserId, row.periodYearMonth],
        );
      } else if (row.type === CommissionType.GLOBAL && row.periodYearMonth && isQuarterPeriodKey(row.periodYearMonth)) {
        const { start, end } = quarterRangeSettlement(row.periodYearMonth);
        await q.query(
          `UPDATE orders o SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL
            WHERE o.commission_refund_applied_cents > 0 AND ${attr} >= $1 AND ${attr} < $2`,
          [start, end],
        );
      }
    } catch (err) {
      this.audit.error({
        action: 'commission.refund.recheck',
        outcome: 'failure',
        resourceType: 'commission_ledger',
        resourceId: row.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** What flushPendingCredits would release: the same rows, with the whole-TWD amount each one pays. */
  async pendingPayoutSummary(): Promise<{ held: boolean; count: number; totalTwd: number }> {
    const raw = await this.ledger
      .createQueryBuilder('c')
      .select('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(FLOOR(c.payout_amount)), 0)', 'total')
      .where('c.status = :status', { status: CommissionLedgerStatus.PENDING })
      .andWhere('c.wallet_tx_id IS NULL')
      .andWhere('c.payout_amount > 0')
      .getRawOne<{ count: string; total: string }>();
    return { held: isCommissionPayoutHeld(), count: Number(raw?.count ?? 0), totalTwd: Number(raw?.total ?? 0) };
  }

  /**
   * Release held PENDING rows to CREDITED + wallet when COMMISSION_PAYOUT_HOLD is off.
   * Idempotent per ledger id (skips rows that already have walletTxId / CREDITED).
   */
  async flushPendingCredits(opts?: {
    periodYearMonth?: string | null;
    limit?: number;
  }): Promise<{ flushed: number; skipped: number }> {
    if (isCommissionPayoutHeld()) {
      this.audit.info({
        action: 'commission.flush.skip',
        outcome: 'success',
        resourceType: 'commission_ledger',
        meta: { reason: 'COMMISSION_PAYOUT_HOLD' },
      });
      return { flushed: 0, skipped: 0 };
    }

    const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 2000);
    const qb = this.ledger
      .createQueryBuilder('c')
      .where('c.status = :status', { status: CommissionLedgerStatus.PENDING })
      .andWhere('c.wallet_tx_id IS NULL')
      .orderBy('c.created_at', 'ASC')
      .take(limit);
    if (opts?.periodYearMonth) {
      qb.andWhere('c.period_year_month = :ym', { ym: opts.periodYearMonth });
    }
    const pending = await qb.getMany();

    let flushed = 0;
    let skipped = 0;
    for (const row of pending) {
      const amount = Number(row.payoutAmount);
      if (!(amount > 0)) {
        skipped += 1;
        continue;
      }
      try {
        await this.ledger.manager.transaction(async (em) => {
          const locked = await em.getRepository(CommissionLedger).findOne({
            where: { id: row.id },
            lock: { mode: 'pessimistic_write' },
          });
          if (
            !locked ||
            locked.status !== CommissionLedgerStatus.PENDING ||
            locked.walletTxId
          ) {
            skipped += 1;
            return;
          }
          const reason = this.walletReasonFor(locked.type);
          // MQ-03: a row held before whole-unit payouts may still carry decimals
          const heldCents = Number(toCents(locked.payoutAmount));
          const amountTwd = Math.floor(heldCents / 100);
          const points = amountTwd;
          const before = (locked.meta?.rounding ?? null) as RoundingMeta | null;
          const rounding: RoundingMeta = {
            formulaTwdCents: before?.formulaTwdCents ?? heldCents,
            diffTwdCents: (before?.diffTwdCents ?? 0) + heldCents - amountTwd * 100,
          };
          if (points === 0) {
            locked.status = CommissionLedgerStatus.VOID;
            locked.payoutAmount = '0.00';
            locked.meta = {
              ...(locked.meta ?? {}),
              points: 0,
              currency: 'PTS',
              payoutAmountTwd: 0,
              rounding,
              payoutHold: false,
              voidReason: BELOW_ONE_POINT,
            };
            await em.getRepository(CommissionLedger).save(locked);
            skipped += 1;
            return;
          }
          locked.payoutAmount = amountTwd.toFixed(2);
          const tx = await this.walletLedger.credit(
            {
              userId: locked.beneficiaryUserId,
              amount: points.toFixed(2),
              reason,
              refType: 'commission_ledger',
              refId: locked.id,
              meta: {
                type: locked.type,
                idempotencyKey: locked.idempotencyKey,
                flush: true,
                currency: 'PTS',
                payoutAmountTwd: amountTwd,
                points,
              },
            },
            em,
          );
          locked.status = CommissionLedgerStatus.CREDITED;
          locked.walletTxId = tx.id;
          locked.creditedAt = tx.createdAt ?? new Date();
          locked.meta = {
            ...(locked.meta ?? {}),
            points,
            currency: 'PTS',
            payoutAmountTwd: amountTwd,
            rounding,
            payoutHold: false,
            flushedAt: new Date().toISOString(),
          };
          await em.getRepository(CommissionLedger).save(locked);
          flushed += 1;
        });
      } catch (err) {
        skipped += 1;
        this.audit.error({
          action: 'commission.flush',
          outcome: 'failure',
          resourceType: 'commission_ledger',
          resourceId: row.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.audit.info({
      action: 'commission.flush',
      outcome: 'success',
      resourceType: 'commission_ledger',
      meta: {
        flushed,
        skipped,
        periodYearMonth: opts?.periodYearMonth ?? null,
      },
    });
    return { flushed, skipped };
  }

  /**
   * Full reversal of every active commission of `type` tied to an order
   * (REF-002 legacy entry point, no production caller: the order is not read, so use
   * reconcileRefundForOrder for anything real).
   * Same machinery as the proportional path: reconcile to C = T.
   */
  async reverseBySourceOrderIdempotent(
    sourceOrderId: string,
    type: CommissionType = CommissionType.REFERRAL,
  ): Promise<CommissionLedger | null> {
    const originals = await this.ledger.find({
      where: { sourceOrderId, type },
    });
    const active = originals.filter(
      (r) =>
        r.status === CommissionLedgerStatus.CREDITED ||
        r.status === CommissionLedgerStatus.PENDING,
    );
    if (!active.length) return null;

    let last: CommissionLedger | null = null;
    for (const original of active) {
      const outcome = await this.ledger.manager.transaction((em) =>
        this.reconcileLocked(em, original.id, fullRefundTarget(sourceOrderId)),
      );
      if (outcome.shortfall) {
        await this.reportReversalFailure(outcome.shortfall, sourceOrderId);
        continue;
      }
      if (outcome.row) last = outcome.row;
    }
    return last;
  }

  /**
   * C1-1: bring every active commission row that includes an order in line with what has
   * been refunded so far. State based and idempotent: the target is read from the database
   * (order total, completed RMA amounts, or REFUNDED = 100%), so a duplicate or late trigger
   * only finds nothing left to do. Called after a refund completes (full or partial), after a
   * commission is credited to an already (partly) refunded order, and by the hourly sweep.
   *
   * Rows that include the order (see candidateRows / shareOf):
   *  - REFERRAL: the row of the order (share 1).
   *  - TEAM: rows of the buyer's month (branch root = buyer): share = order subtotal / row base.
   *  - GLOBAL: rows of the quarter: share = order subtotal / fund GMV (meta.gmv), per recipient.
   * Each row is reconciled in its own transaction under a pessimistic lock. A wallet shortfall
   * FAILS CLOSED for that row only (parked, retried by the sweep); other rows continue. The
   * order's applied marker only advances when every row is done, which is what the sweep reads.
   */
  async reconcileRefundForOrder(
    orderId: string,
    rmaId?: string,
    opts?: { retry?: boolean },
  ): Promise<{ rows: number; reversed: number; parked: number; failed: number }> {
    const ctx = await this.loadRefundContext(orderId);
    if (!ctx) return { rows: 0, reversed: 0, parked: 0, failed: 0 };
    const rows = await this.candidateRows(ctx);
    // N6: the runs that counted this order are read AFTER the candidate rows: a run created in between was
    // either seen by the candidate query (and is resolved here) or not (and its row is caught by the re-look below)
    ctx.baseRuns = await this.loadBaseRuns(orderId);
    let reversed = 0;
    let parked = 0;
    let failed = 0;
    let firstError: Error | null = null;
    for (const group of await this.periodGroups(ctx)) {
      try {
        const out = await this.ledger.manager.transaction((em) => this.reconcileGroup(em, group, ctx, rmaId));
        parked += out.shortfalls.length;
        for (const s of out.shortfalls) {
          if (!opts?.retry) await this.reportReversalFailure(s, orderId);
        }
        for (const step of out.steps) {
          reversed += 1;
          this.auditReversalStep(step, opts?.retry);
        }
      } catch (err) {
        failed += 1;
        firstError ??= err instanceof Error ? err : new Error(String(err));
        if (opts?.retry) await this.auditRetryError(group.anchorId, err);
      }
    }
    for (const row of rows) {
      if (isPeriodBonus(row)) continue; // settled per receiver above
      const share = this.shareOf(row, ctx);
      if (!share) continue;
      // already applied up to this refund (cumulative state only grows): no transaction, no lock
      const done = (row.meta?.refund as RefundMeta | undefined)?.byOrder?.[orderId];
      if (done && BigInt(done.applied) >= ctx.target.refundedCents && !row.meta?.reversalPending) continue;
      try {
        const outcome = await this.ledger.manager.transaction((em) =>
          this.reconcileLocked(em, row.id, { ...ctx.target, ...share, rmaId }),
        );
        if (outcome.shortfall) {
          parked += 1;
          if (!opts?.retry) await this.reportReversalFailure(outcome.shortfall, orderId);
          // Audit rows are exempt from retention, so an hourly retry of a row that stays
          // stuck must not add one per hour: only on a state change.
          else if (outcome.shortfall.changed) this.auditShortfall(row, outcome.shortfall, orderId);
        } else if (outcome.step) {
          reversed += 1;
          this.auditReversalStep(outcome.step, opts?.retry);
        }
      } catch (err) {
        failed += 1;
        firstError ??= err instanceof Error ? err : new Error(String(err));
        if (opts?.retry) await this.auditRetryError(row.id, err);
      }
    }
    if (parked === 0 && failed === 0) {
      await this.ledger.manager.query(
        `UPDATE orders SET commission_refund_applied_cents = GREATEST(commission_refund_applied_cents, $2::bigint) WHERE id = $1`,
        [orderId, ctx.target.refundedCents.toString()],
      );
      // A row created between the candidate read and the marker write had its own re-queue
      // (recheckRefundsFor) swallowed by this write: look again AFTER it and re-queue if one appeared.
      const seen = new Set(rows.map((r) => r.id));
      if ((await this.candidateIds(ctx)).some((id) => !seen.has(id))) {
        await this.ledger.manager.query(
          `UPDATE orders SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL WHERE id = $1`,
          [orderId],
        );
      }
    }
    if (firstError && !opts?.retry) throw firstError;
    return { rows: rows.length, reversed, parked, failed };
  }

  /**
   * The TEAM / GLOBAL bonuses that counted this order: one group per receiver and period run for TEAM (the month is cut
   * once, on the sum of all the lines), one per line for GLOBAL (each fund share is cut on its own).
   */
  private async periodGroups(ctx: RefundContext): Promise<PeriodGroup[]> {
    const runIds = [...ctx.baseRuns.keys()];
    if (!runIds.length) return [];
    const found = (await this.ledger.manager.query(
      `SELECT c.id, c.type, c.beneficiary_user_id AS "beneficiaryUserId", c.meta->>'baseRunId' AS "runId"
         FROM commission_ledger c
        WHERE c.meta->>'baseRunId' = ANY($1::text[]) AND c.meta->'rounding' ? 'formulaTwdCents'
          AND c.meta->>'reversal' IS DISTINCT FROM 'true'
          AND (c.type = 'GLOBAL' OR (c.type = 'TEAM' AND c.branch_root_user_id = $2))
          -- already settled for this much of the refund: no transaction, no lock (a line credited later is not marked)
          AND EXISTS (SELECT 1 FROM commission_ledger l
                       WHERE l.meta->>'baseRunId' = c.meta->>'baseRunId' AND l.meta->>'reversal' IS DISTINCT FROM 'true'
                         AND (l.id = c.id OR (c.type = 'TEAM' AND l.type = 'TEAM' AND l.beneficiary_user_id = c.beneficiary_user_id))
                         AND COALESCE((l.meta->'refundSeen'->>$3::text)::bigint, 0) < $4::bigint)
        ORDER BY c.id`,
      [runIds, ctx.buyerId, ctx.orderId, ctx.target.refundedCents.toString()],
    )) as Array<{ id: string; type: CommissionType; beneficiaryUserId: string; runId: string }>;
    return found.map((r) => ({
      anchorId: r.id,
      type: r.type,
      beneficiaryUserId: r.beneficiaryUserId,
      runId: r.runId,
    }));
  }

  /**
   * MQ-03 / MQ-12: after a refund a receiver keeps exactly floor(bonus recomputed on what is left of the base), so the
   * cut-off fractions stay with the company here too. Worked out from the stored state (formula value of every line, the
   * refunds of the orders the run counted), so replays and any refund order give the same result. What is above that
   * amount is taken back, from the refunded buyer's line first.
   */
  private async reconcileGroup(
    em: EntityManager,
    group: PeriodGroup,
    ctx: RefundContext,
    rmaId?: string,
  ): Promise<{ steps: ReversalStep[]; shortfalls: ReversalShortfall[] }> {
    const repo = em.getRepository(CommissionLedger);
    const team = group.type === CommissionType.TEAM;
    // locked in id order: two refunds of one receiver queue up instead of deadlocking
    const lines = (
      await repo.find({
        where: team
          ? { type: group.type, beneficiaryUserId: group.beneficiaryUserId }
          : { id: group.anchorId },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      })
    ).filter((r) => r.meta?.baseRunId === group.runId && r.meta?.reversal !== true);

    const counted = (await em.query(
      `SELECT o.buyer_id AS buyer, b.subtotal_cents::text AS cents, o.status,
              COALESCE(ROUND(o.total * 100), 0)::text AS total,
              COALESCE((SELECT SUM(ROUND(r.refund_amount * 100)) FROM rma_requests r
                         WHERE r.order_id = o.id AND r.status = $2), 0)::text AS refunded
         FROM commission_base_orders b JOIN orders o ON o.id = b.order_id
        WHERE b.run_id = $1`,
      [group.runId, RmaStatus.COMPLETED],
    )) as Array<{ buyer: string; cents: string; status: OrderStatus; total: string; refunded: string }>;
    /** refunded part (cents x SCALE) of the counted base, per buyer and for the whole run ('') */
    const gone = new Map<string, bigint>();
    for (const o of counted) {
      const cents = BigInt(o.cents);
      const total = BigInt(o.total);
      let part = 0n;
      if (o.status === OrderStatus.REFUNDED) part = cents * SCALE;
      else if (total > 0n) {
        const back = BigInt(o.refunded) < total ? BigInt(o.refunded) : total;
        part = divRound(cents * back * SCALE, total);
      }
      gone.set(o.buyer, (gone.get(o.buyer) ?? 0n) + part);
      gone.set('', (gone.get('') ?? 0n) + part);
    }

    let exact = 0n; // TWD cents x SCALE
    let evenTarget: bigint | null = null; // GLOBAL: whole TWD cents, the same for everybody of the fund
    for (const row of lines) {
      const base = team ? toCents(row.baseAmount) : toCents(Number(row.meta?.gmv ?? 0).toFixed(2));
      if (base <= 0n) continue;
      let left = base * SCALE - (gone.get(team ? String(row.branchRootUserId) : '') ?? 0n);
      if (left < 0n) left = 0n;
      const eligible = Number(row.meta?.eligible);
      if (!team && Number.isInteger(eligible) && eligible > 0) {
        // BUG-020: the fund is worked out again on the net GMV and split evenly, as the quarter job does (fund floored to
        // the cent, everybody floor(fund / n)), so people of one tier always keep the same amount
        const pct = toDecimalParts(Number(row.ratePercent));
        const pctDen = 10n ** BigInt(pct.scale) * 100n;
        const stored = Number(row.meta?.fundAmount);
        const paidFund = Number.isFinite(stored) && stored > 0 ? toCents(stored.toFixed(2)) : null;
        // the stored rate gives back the fund that was paid (the normal case): use it on the net GMV; otherwise (rate
        // changed between two attempts of the quarter) take the same part of the paid fund
        const fundCents =
          paidFund === null || (base * pct.digits) / pctDen === paidFund
            ? (left * pct.digits) / (SCALE * pctDen)
            : (paidFund * left) / (base * SCALE);
        evenTarget = (evenTarget ?? 0n) + (fundCents / (BigInt(eligible) * 100n)) * 100n;
        continue;
      }
      const formula = BigInt((row.meta?.rounding as RoundingMeta).formulaTwdCents);
      exact += divRound(formula * left, base);
    }
    const target = evenTarget ?? (exact / (SCALE * 100n)) * 100n;

    const active = lines.filter(
      (r) => r.status === CommissionLedgerStatus.CREDITED || r.status === CommissionLedgerStatus.PENDING,
    );
    const mine = (r: CommissionLedger) => (r.branchRootUserId === ctx.buyerId ? 0 : 1);
    active.sort((a, b) => mine(a) - mine(b));
    const kept = new Map(active.map((r) => [r.id, toCents(r.payoutAmount)]));
    let excess = [...kept.values()].reduce((a, v) => a + v, 0n) - target;
    const steps: ReversalStep[] = [];
    const shortfalls: ReversalShortfall[] = [];
    for (const row of active) {
      if (excess <= 0n) break;
      const have = kept.get(row.id)!;
      const cut = have < excess ? have : excess;
      if (cut <= 0n) continue;
      const out = await this.reconcileLocked(em, row.id, { ...ctx.target, rmaId }, cut);
      if (out.shortfall) shortfalls.push(out.shortfall);
      else if (out.step) steps.push(out.step);
      excess -= cut;
    }
    if (!shortfalls.length) {
      await em.query(
        `UPDATE commission_ledger
            SET meta = jsonb_set(meta, '{refundSeen}', COALESCE(meta->'refundSeen', '{}'::jsonb) || jsonb_build_object($2::text, $3::bigint))
          WHERE id = ANY($1::uuid[])`,
        [lines.map((r) => r.id), ctx.orderId, ctx.target.refundedCents.toString()],
      );
    }
    return { steps, shortfalls };
  }

  /** Refund state of an order as stored right now; null = nothing refunded (or no order / total). */
  private async loadRefundContext(orderId: string): Promise<RefundContext | null> {
    const manager = this.ledger.manager;
    const order = await manager.getRepository(Order).findOne({
      where: { id: orderId },
      select: ['id', 'status', 'total', 'subtotal', 'buyerId', 'salesEligibleAt', 'salesEligibleBeforeRefundAt'],
    });
    if (!order || order.total == null) return null;
    const total = toCents(order.total);
    let refunded: bigint;
    if (order.status === OrderStatus.REFUNDED) {
      refunded = total > 0n ? total : 1n;
    } else if (total <= 0n) {
      return null;
    } else {
      const sum = (await manager.query(
        `SELECT COALESCE(SUM(ROUND(refund_amount * 100)), 0)::text AS cents
           FROM rma_requests WHERE order_id = $1 AND status = $2`,
        [orderId, RmaStatus.COMPLETED],
      )) as Array<{ cents: string }>;
      refunded = BigInt(sum[0]?.cents ?? '0');
      if (refunded <= 0n) return null;
      if (refunded > total) refunded = total;
    }
    let refundedAt: Date | null = null;
    if (order.status === OrderStatus.REFUNDED) {
      const h = (await manager.query(
        `SELECT max(created_at) AS at FROM order_status_history WHERE order_id = $1 AND to_status = $2`,
        [orderId, OrderStatus.REFUNDED],
      )) as Array<{ at?: Date | null }>;
      refundedAt = h[0]?.at ? new Date(h[0].at) : null;
    }
    const attributionAt = order.salesEligibleAt ?? order.salesEligibleBeforeRefundAt ?? null;
    return {
      orderId,
      buyerId: order.buyerId,
      subtotalCents: toCents(order.subtotal),
      attributionAt: attributionAt ? new Date(attributionAt) : null,
      refundedAt,
      baseRuns: new Map<string, bigint>(),
      target: {
        orderId,
        refundedCents: refunded,
        totalCents: total > 0n ? total : 1n,
        shareNum: 1n,
        shareDen: 1n,
      },
    };
  }

  /** Runs of the period jobs that counted the order: run id -> subtotal cents as counted. */
  private async loadBaseRuns(orderId: string): Promise<Map<string, bigint>> {
    const runs = (await this.ledger.manager.query(
      `SELECT run_id::text AS run_id, subtotal_cents::text AS cents FROM commission_base_orders WHERE order_id = $1`,
      [orderId],
    )) as Array<{ run_id?: string; cents?: string }>;
    const out = new Map<string, bigint>();
    for (const r of runs) if (typeof r.run_id === 'string' && typeof r.cents === 'string') out.set(r.run_id, BigInt(r.cents));
    return out;
  }

  /**
   * Ids of the active rows that may include the order: the order's own source-order rows (REFERRAL) plus the TEAM / GLOBAL rows below.
   * (The source-order branch matters for the re-look after the marker write: a REFERRAL credited meanwhile must be seen.) Rows of a period run that COUNTED the order are
   * found through the inclusion snapshot (commission_base_orders -> meta.baseRunId, index
   * idx_commission_ledger_base_run); rows without a run id (legacy / base not stored) fall back to the buyer's month
   * (TEAM) and the quarter (GLOBAL) of the order. Two UNION branches so each one uses its own index.
   */
  private async candidateIds(ctx: RefundContext): Promise<string[]> {
    let month: string | null = null;
    let quarter: string | null = null;
    let monthStart: Date | null = null;
    let monthEnd: Date | null = null;
    if (ctx.attributionAt) {
      const { y, m } = wallClockSettlement(ctx.attributionAt);
      month = `${y}-${String(m).padStart(2, '0')}`;
      quarter = periodKeyForInstant(ctx.attributionAt);
      ({ start: monthStart, end: monthEnd } = monthRangeSettlement(month));
    }
    const ids = (await this.ledger.manager.query(
      `SELECT c.id AS id FROM commission_ledger c
        WHERE c.status IN ('CREDITED', 'PENDING') AND c.source_order_id IS DISTINCT FROM $1::uuid
          AND c.meta->>'baseRunId' IN (SELECT run_id::text FROM commission_base_orders WHERE order_id = $1)
          AND (c.type <> 'TEAM' OR c.branch_root_user_id = $2)
       UNION
       SELECT c.id AS id FROM commission_ledger c
        WHERE c.status IN ('CREDITED', 'PENDING') AND c.source_order_id IS DISTINCT FROM $1::uuid
          AND c.meta->>'baseRunId' IS NULL
          AND ((c.type = 'TEAM' AND c.branch_root_user_id = $2 AND c.period_year_month = $3::text)
            OR (c.type = 'GLOBAL' AND c.period_year_month = $4::text))
       UNION
       SELECT c.id AS id FROM commission_ledger c
        WHERE c.status IN ('CREDITED', 'PENDING') AND c.source_order_id = $1::uuid
       UNION
       -- MQ-08: a 12-month bonus falls when a refund leaves one of its months without any qualifying order
       SELECT c.id AS id FROM commission_ledger c
        WHERE c.status IN ('CREDITED', 'PENDING') AND c.type = 'LOYALTY' AND c.beneficiary_user_id = $2
          AND c.meta->'chainMonths' ? $3::text
          AND EXISTS (SELECT 1 FROM orders r WHERE r.id = $1::uuid AND r.subtotal >= $7
                         AND (r.status = 'REFUNDED' OR ${keptSubtotalSql('r')} < $7))
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.buyer_id = $2 AND o.status <> 'REFUNDED' AND ${keptSubtotalSql('o')} >= $7
                             AND o.sales_eligible_at >= $5::timestamptz AND o.sales_eligible_at < $6::timestamptz)`,
      [ctx.orderId, ctx.buyerId, month, quarter, monthStart, monthEnd, LOYALTY_MONTHLY_THRESHOLD_TWD],
    )) as Array<{ id?: string }>;
    return ids.map((r) => r.id).filter((id): id is string => typeof id === 'string');
  }

  /** Active rows that may include the order: its own source-order rows plus the snapshot / fallback candidates. */
  private async candidateRows(ctx: RefundContext): Promise<CommissionLedger[]> {
    const active = [CommissionLedgerStatus.CREDITED, CommissionLedgerStatus.PENDING];
    const rows = await this.ledger.find({
      where: active.map((status) => ({ sourceOrderId: ctx.orderId, status })) as never,
    });
    const wanted = await this.candidateIds(ctx);
    const have = new Set(rows.map((r) => r.id));
    const more = wanted.filter((id) => !have.has(id));
    if (more.length) rows.push(...(await this.ledger.find({ where: { id: In(more) } })));
    return rows;
  }

  /**
   * The row's share of THIS order as a fraction num/den of the row, or null when the row did
   * not include the order. A row whose base was read (meta.baseAt, else created_at) after the order was fully refunded (the period job
   * skips REFUNDED orders) or before the order became eligible never included it. A partial
   * refund before the period job is NOT netted by the job, so those rows are included.
   * Orders without a known period (full refunds before the C1-1 migration) match no TEAM /
   * GLOBAL row at all (candidateRows needs attributionAt).
   */
  private shareOf(
    row: CommissionLedger,
    ctx: RefundContext,
  ): { shareNum: bigint; shareDen: bigint; refundedCents?: bigint } | null {
    if (row.sourceOrderId === ctx.orderId) return { shareNum: 1n, shareDen: 1n };
    // MQ-08: candidateIds returns a LOYALTY row only when this refund breaks it, and then all of it goes back
    if (row.type === CommissionType.LOYALTY) {
      // all of it, also when the order itself was only partly refunded
      return Array.isArray(row.meta?.chainMonths)
        ? { shareNum: 1n, shareDen: 1n, refundedCents: ctx.target.totalCents }
        : null;
    }
    if (row.type !== CommissionType.TEAM && row.type !== CommissionType.GLOBAL) return null;
    const runId = typeof row.meta?.baseRunId === 'string' ? row.meta.baseRunId : null;
    let counted: bigint | null = null; // subtotal cents the run counted for THIS order
    if (runId) {
      // exact: the order is in the run's stored base or it is not (no clocks involved)
      counted = ctx.baseRuns.get(runId) ?? null;
      if (counted === null) return null;
    } else {
      // no stored base: compare clocks (legacy rows). The row's base was READ by the period job at
      // meta.baseAt (created_at only as a fallback).
      const baseAtRaw = typeof row.meta?.baseAt === 'string' ? Date.parse(row.meta.baseAt) : NaN;
      const created = Number.isFinite(baseAtRaw) ? baseAtRaw : row.createdAt.getTime();
      if (ctx.attributionAt && created < ctx.attributionAt.getTime()) return null;
      if (ctx.refundedAt && created > ctx.refundedAt.getTime()) return null;
    }
    let den: bigint;
    if (row.type === CommissionType.TEAM) {
      den = toCents(row.baseAmount);
    } else {
      const gmv = Number(row.meta?.gmv);
      if (!Number.isFinite(gmv) || gmv <= 0) return null;
      den = toCents(gmv.toFixed(2));
    }
    if (den <= 0n) return null;
    const own = counted ?? ctx.subtotalCents;
    const num = own < den ? own : den;
    if (num <= 0n) return null;
    return { shareNum: num, shareDen: den };
  }

  /**
   * Hourly sweep: orders whose refunded cents are above their applied marker (see
   * reconcileRefundForOrder), least recently tried first (NULL = never tried / re-queued) so
   * permanently parked orders rotate to the back and cannot starve the rest. Covers lost events, rows parked before MQ-04 (a wallet
   * shortfall no longer parks anything), unknown credited points and
   * commissions credited after the refund. Retries only audit state changes.
   */
  @Cron('17 * * * *')
  async retryPendingReversals(limit = 200): Promise<{ retried: number; reversed: number }> {
    const cap = Math.min(Math.max(limit, 1), 1000);
    const candidates = (await this.ledger.query(
      `SELECT o.id AS id
         FROM orders o
        WHERE o.commission_refund_applied_cents <
              CASE WHEN o.status = $1 THEN ROUND(o.total * 100)
                   ELSE COALESCE((SELECT SUM(ROUND(r.refund_amount * 100))
                                    FROM rma_requests r
                                   WHERE r.order_id = o.id AND r.status = $2), 0)
              END
        ORDER BY o.commission_refund_attempt_at ASC NULLS FIRST, o.id ASC
        LIMIT $3`,
      [OrderStatus.REFUNDED, RmaStatus.COMPLETED, cap],
    )) as Array<{ id: string }>;
    let reversed = 0;
    for (const c of candidates) {
      // stamp BEFORE the attempt: an order that stays parked / failing goes to the back of the queue, and a
      // re-queue (attempt cleared by recheckRefundsFor) that lands during the attempt is not overwritten
      await this.ledger.manager
        .query(`UPDATE orders SET commission_refund_attempt_at = clock_timestamp() WHERE id = $1`, [c.id])
        .catch(() => undefined);
      try {
        const r = await this.reconcileRefundForOrder(c.id, undefined, { retry: true });
        reversed += r.reversed;
      } catch {
        // already audited per row
      }
    }
    return { retried: candidates.length, reversed };
  }

  private auditShortfall(row: CommissionLedger, s: ReversalShortfall, orderId: string): void {
    this.audit.error({
      action: 'commission.reversal.failed',
      outcome: 'failure',
      resourceType: 'commission_ledger',
      resourceId: row.id,
      reason: s.reason,
      meta: {
        sourceOrderId: orderId,
        beneficiaryUserId: s.beneficiaryUserId,
        points: s.points,
        attempts: s.attempts,
        retry: true,
      },
    });
  }

  /**
   * Unexpected error on a retry: audit it only when the (normalised) error text differs
   * from the one recorded on the row. The check and the write happen under the row lock on
   * the CURRENT meta, never on a pre-lock snapshot.
   */
  private async auditRetryError(rowId: string, err: unknown): Promise<void> {
    const reason = normalizeErrorText(err);
    let first = true;
    try {
      first = await this.ledger.manager.transaction(async (em) => {
        const repo = em.getRepository(CommissionLedger);
        const locked = await repo.findOne({
          where: { id: rowId },
          lock: { mode: 'pessimistic_write' },
        });
        // a concurrent reversal may have finished (VOID) since the failure
        if (!locked || locked.status === CommissionLedgerStatus.VOID) return false;
        if (locked.meta?.reversalRetryError === reason) return false;
        locked.meta = { ...(locked.meta ?? {}), reversalRetryError: reason };
        await repo.save(locked);
        return true;
      });
    } catch {
      // cannot dedupe: audit this once rather than lose the signal
    }
    if (!first) return;
    this.audit.error({
      action: 'commission.reversal.failed',
      outcome: 'failure',
      resourceType: 'commission_ledger',
      resourceId: rowId,
      reason,
      meta: { retry: true },
    });
  }

  private auditReversalStep(step: ReversalStep, retry = false): void {
    this.audit.info({
      action: 'commission.reversal',
      outcome: 'success',
      resourceType: 'commission_ledger',
      resourceId: step.ledgerId,
      meta: {
        sourceOrderId: step.orderId,
        type: step.type,
        rmaId: step.rmaId ?? null,
        refundedCents: step.refundedCents,
        totalCents: step.totalCents,
        share: step.share,
        pointsReversed: step.pointsReversed,
        twdReduced: step.twdReduced,
        pending: step.wasPending,
        full: step.full,
        ...(retry ? { retry: true } : {}),
      },
    });
  }

  /**
   * Reconcile ONE row to the cumulative refund of ONE order, under a pessimistic lock on the
   * row. The row keeps its identity: a step reduces the TWD amount (and, once credited, debits
   * points) and records what was applied per order in meta.refund; a 100% step (REFERRAL, share
   * 1) voids it and writes the reverse row, as before. TEAM / GLOBAL rows serve many orders and
   * are never voided by one order: only that order's share is reversed.
   *
   * With f = shareNum x min(C, T) / (shareDen x T) (C refunded, T order total, cents):
   *   TWD target     = floor(gross x f)                        (cumulative per order)
   *   points target  = floor(credited x (gross x f - reducedWhileHeld) / (gross - heldTotal))
   * both single BigInt floors on cumulative values, so a sequence of steps never sums per-step
   * floors (INV-B), and the points debited never exceed what was credited (INV-A, capped again
   * below against the row total). Points are the EXACT stored credited points (wallet tx
   * amount), never recomputed from TWD or the current rate. Replays find nothing to do
   * (applied >= C) or hit the unique step key.
   */
  private async reconcileLocked(
    em: EntityManager,
    originalId: string,
    target: RefundTarget,
    /** TEAM / GLOBAL (reconcileGroup): TWD cents to take back from this row now, already worked out for the receiver. */
    periodCut?: bigint,
  ): Promise<{
    row: CommissionLedger | null;
    step?: ReversalStep;
    shortfall?: ReversalShortfall;
  }> {
    const repo = em.getRepository(CommissionLedger);
    const locked = await repo.findOne({
      where: { id: originalId },
      lock: { mode: 'pessimistic_write' },
    });
    const total = target.totalCents;
    const refunded = target.refundedCents > total ? total : target.refundedCents;
    const fullShare = target.shareNum >= target.shareDen;
    const full = periodCut === undefined && refunded >= total && fullShare;
    const baseKey = locked?.idempotencyKey ?? '';
    if (locked && full) {
      const legacy = await repo.findOne({ where: { idempotencyKey: `REVERSE:${baseKey}` } });
      if (legacy) return { row: legacy };
    }
    if (
      !locked ||
      (locked.status !== CommissionLedgerStatus.CREDITED &&
        locked.status !== CommissionLedgerStatus.PENDING)
    ) {
      return { row: null };
    }
    const m = (locked.meta ?? {}) as Record<string, unknown>;
    const rm = readRefundMeta(m.refund, locked);
    const st = rm.byOrder[target.orderId] ?? { applied: 0, reducedTwd: 0, rac: 0, debitedPts: 0 };
    if (periodCut === undefined && refunded <= BigInt(st.applied) && !m.reversalPending) return { row: null };
    if (refunded <= 0n) return { row: null };

    const gross = BigInt(rm.grossTwdCents);
    const sumReduced = Object.values(rm.byOrder).reduce((a, o) => a + BigInt(o.reducedTwd), 0n);
    const sumDebited = Object.values(rm.byOrder).reduce((a, o) => a + BigInt(o.debitedPts), 0n);
    const numr = target.shareNum * refunded; // f = numr / den
    const den = target.shareDen * total;
    // MQ-03: a clawback moves whole units only (cumulative floor per order).
    const tTarget =
      periodCut !== undefined
        ? BigInt(st.reducedTwd) + periodCut
        : fullShare && refunded >= total
          ? gross
          : ((gross * numr) / (den * 100n)) * 100n;
    const oldReduced = BigInt(st.reducedTwd);
    let newReduced = tTarget > oldReduced ? tTarget : oldReduced;
    // A TEAM / GLOBAL row serves many orders: once the fully refunded orders make up its whole base, the row is gone and
    // the units left over by the per-order floors are taken too.
    const orderShare = refunded >= total ? Number(target.shareNum) : st.sn;
    const refundedShare = Object.entries(rm.byOrder).reduce(
      (a, [id, o]) => a + (id === target.orderId ? 0n : BigInt(o.sn ?? 0)),
      BigInt(orderShare ?? 0),
    );
    const voided =
      full ||
      sumReduced - oldReduced + newReduced >= gross ||
      (periodCut === undefined && !fullShare && refundedShare >= target.shareDen);
    if (voided) newReduced = gross - (sumReduced - oldReduced);
    const sumReducedAfter = sumReduced - oldReduced + newReduced;

    const writeMeta = (
      next: OrderRefundState,
      extra?: { credited?: boolean; racTotal?: number },
    ): Record<string, unknown> => {
      const kept: Record<string, unknown> = { ...m };
      delete kept.reversalPending;
      delete kept.reversalPendingReason;
      delete kept.reversalPendingAt;
      delete kept.reversalRetryError;
      return {
        ...kept,
        refund: {
          ...rm,
          ...(extra ?? {}),
          byOrder: { ...rm.byOrder, [target.orderId]: next },
        },
        ...(voided ? { voidReason: 'order_refunded', reversedAt: new Date().toISOString() } : {}),
      };
    };

    if (locked.status === CommissionLedgerStatus.PENDING) {
      // Held row: nothing in the wallet yet, so cancel / reduce the TWD amount;
      // a later flush credits the reduced amount.
      locked.meta = writeMeta({ ...st, applied: Number(refunded), reducedTwd: Number(newReduced), sn: orderShare });
      locked.payoutAmount = fromCents(voided ? gross : gross - sumReducedAfter);
      if (voided) locked.status = CommissionLedgerStatus.VOID;
      const saved = await repo.save(locked);
      return {
        row: saved,
        step: this.stepOf(saved, target, refunded, 0n, newReduced - oldReduced, true, voided),
      };
    }

    // CREDITED: debit exactly the credited points, in proportion.
    const points = await this.creditedPoints(em, locked);
    if (points == null) {
      return this.markReversalPending(repo, locked, 'credited_points_unknown', null);
    }
    const pCents = toCents(points.toFixed(2));
    // TWD already cut while the row was still held (before it was credited), per order and in total.
    const firstCredited = rm.credited !== true;
    if (firstCredited) {
      // fix the held-phase cut of EVERY order of this row at the moment it is credited
      for (const o of Object.values(rm.byOrder)) o.rac = o.reducedTwd;
    }
    const racTotal = firstCredited ? sumReduced : BigInt(rm.racTotal ?? 0);
    const rac = firstCredited ? BigInt(st.reducedTwd) : BigInt(st.rac);
    const basis = gross - racTotal;
    let pTarget = 0n;
    if (basis > 0n) {
      const numer = gross * numr - rac * den;
      pTarget = numer <= 0n ? 0n : ((pCents * numer) / (basis * den * 100n)) * 100n;
    }
    // a period cut takes the same part of the points still in the row as of its TWD (1 point = 1 TWD: the same number)
    if (periodCut !== undefined && gross > sumReduced) {
      pTarget = BigInt(st.debitedPts) + (((pCents - sumDebited) * periodCut) / ((gross - sumReduced) * 100n)) * 100n;
    }
    // the row is gone: take back everything that was credited and is still in it
    if (voided) pTarget = pCents - sumDebited + BigInt(st.debitedPts);
    if (pTarget > pCents) pTarget = pCents;
    let delta = pTarget > BigInt(st.debitedPts) ? pTarget - BigInt(st.debitedPts) : 0n;
    if (delta > pCents - sumDebited) delta = pCents - sumDebited; // never above what was credited
    if (delta < 0n) delta = 0n;

    const reverseId = randomUUID();
    let debitTxId: string | null = null;
    if (delta > 0n && locked.walletTxId) {
      const tx = await this.walletLedger.debitAvailable(
        {
          userId: locked.beneficiaryUserId,
          amount: fromCents(delta),
          // MQ-04: the whole clawback is taken now; the wallet may go below zero and new points cover it first
          allowNegative: true,
          reason: this.walletReasonFor(locked.type),
          refType: 'commission_ledger_reverse',
          refId: reverseId,
          meta: {
            originalLedgerId: locked.id,
            sourceOrderId: target.orderId,
            reversal: true,
            currency: 'PTS',
            points: Number(delta) / 100,
            refundedCents: Number(refunded),
            totalCents: Number(total),
            ...(target.rmaId ? { rmaId: target.rmaId } : {}),
          },
        },
        em,
      );
      debitTxId = tx.id;
    }

    locked.meta = writeMeta(
      {
        applied: Number(refunded),
        reducedTwd: Number(newReduced),
        rac: Number(rac),
        debitedPts: Number(BigInt(st.debitedPts) + delta),
        sn: orderShare,
      },
      { credited: true, racTotal: Number(racTotal) },
    );
    // Reports sum CREDITED payouts: keep the row at the not yet refunded TWD amount.
    locked.payoutAmount = fromCents(voided ? gross : gross - sumReducedAfter);
    if (voided) locked.status = CommissionLedgerStatus.VOID;
    await repo.save(locked);

    let reverseRow: CommissionLedger | null = null;
    // A step that moves neither TWD nor points leaves no reverse row. MQ-03: a step may cut TWD while the whole-point
    // floor debits nothing; it still needs its row, or the export would keep reporting the cut TWD as paid.
    if (voided || delta > 0n || newReduced > oldReduced) {
      // the base key carries the whole gross: only when nothing was cut since the credit
      const firstCut = sumReduced === racTotal;
      const key =
        voided && firstCut
          ? `REVERSE:${baseKey}`
          : `REVERSE:S:${createHash('sha1')
              .update(`${baseKey}|${target.orderId}|${refunded}${periodCut === undefined ? '' : `|${sumReduced}`}`)
              .digest('hex')}`;
      reverseRow = await repo.save(
        repo.create({
          id: reverseId,
          type: locked.type,
          beneficiaryUserId: locked.beneficiaryUserId,
          beneficiaryRank: locked.beneficiaryRank,
          sourceOrderId: locked.sourceOrderId ?? target.orderId,
          sourceBuyerId: locked.sourceBuyerId,
          branchRootUserId: locked.branchRootUserId,
          periodYearMonth: locked.periodYearMonth,
          baseAmount: locked.baseAmount,
          ratePercent: locked.ratePercent,
          payoutAmount: fromCents(voided && firstCut ? gross : newReduced - oldReduced),
          status: CommissionLedgerStatus.VOID,
          walletTxId: debitTxId,
          idempotencyKey: key,
          meta: {
            originalLedgerId: locked.id,
            reversal: true,
            voidReason: voided ? 'order_refunded' : 'order_partially_refunded',
            points: Number(delta) / 100,
            refundedCents: Number(refunded),
            totalCents: Number(total),
            orderId: target.orderId,
            ...(target.rmaId ? { rmaId: target.rmaId } : {}),
            ...(debitTxId ? { walletDebited: true } : {}),
          },
          creditedAt: null,
        }),
      );
    }
    return {
      row: reverseRow ?? locked,
      step: this.stepOf(locked, target, refunded, delta, newReduced - oldReduced, false, voided),
    };
  }

  private stepOf(
    row: CommissionLedger,
    target: RefundTarget,
    refunded: bigint,
    pointsCents: bigint,
    twdCents: bigint,
    wasPending: boolean,
    full: boolean,
  ): ReversalStep {
    return {
      ledgerId: row.id,
      orderId: target.orderId,
      type: row.type,
      rmaId: target.rmaId,
      refundedCents: Number(refunded),
      totalCents: Number(target.totalCents),
      share: `${target.shareNum}/${target.shareDen}`,
      pointsReversed: Number(pointsCents) / 100,
      twdReduced: Number(twdCents) / 100,
      wasPending,
      full,
    };
  }

  /**
   * Exact points the original credit put into the wallet: the credit wallet
   * transaction amount (PTS) when present, else the ledger meta.points written
   * at credit/flush time. Never recomputed from TWD or the current rate.
   * null = cannot be determined (fail closed).
   */
  private async creditedPoints(
    em: EntityManager,
    row: CommissionLedger,
  ): Promise<number | null> {
    if (row.walletTxId) {
      const tx = await em
        .getRepository(WalletTransaction)
        .findOne({ where: { id: row.walletTxId } });
      if (tx && tx.meta?.currency === 'PTS') {
        const amt = Number(tx.amount);
        if (Number.isFinite(amt) && amt >= 0) return amt;
      }
    }
    const fromMeta = row.meta?.points;
    if (typeof fromMeta === 'number' && Number.isFinite(fromMeta) && fromMeta >= 0) {
      return fromMeta;
    }
    return null;
  }

  private async markReversalPending(
    repo: Repository<CommissionLedger>,
    locked: CommissionLedger,
    reason: string,
    points: number | null,
  ): Promise<{ row: null; shortfall: ReversalShortfall }> {
    const attempts = Number(locked.meta?.reversalAttempts ?? 0) + 1;
    const changed = locked.meta?.reversalPendingReason !== reason;
    const { reversalRetryError: _stale, ...rest } = locked.meta ?? {};
    void _stale;
    locked.meta = {
      ...rest,
      reversalPending: true,
      reversalPendingReason: reason,
      reversalPendingAt: new Date().toISOString(),
      reversalAttempts: attempts,
    };
    await repo.save(locked);
    return {
      row: null,
      shortfall: {
        ledgerId: locked.id,
        beneficiaryUserId: locked.beneficiaryUserId,
        points,
        reason,
        attempts,
        changed,
      },
    };
  }

  private async reportReversalFailure(
    f: ReversalShortfall,
    sourceOrderId: string,
  ): Promise<void> {
    this.audit.error({
      action: 'commission.reversal.failed',
      outcome: 'failure',
      resourceType: 'commission_ledger',
      resourceId: f.ledgerId,
      reason: f.reason,
      meta: {
        sourceOrderId,
        beneficiaryUserId: f.beneficiaryUserId,
        points: f.points,
        attempts: f.attempts,
      },
    });
    try {
      await this.notify.toPayoutStaff(
        'Commission reversal pending',
        `Ledger ${f.ledgerId} (order ${sourceOrderId}): ${f.reason}; ${f.points ?? '?'} points could not be reversed and will be retried.`,
        NotificationType.COMMISSION_JOB_FAILED,
        { orderId: sourceOrderId },
      );
    } catch {
      // notification is best-effort; the audit row above is the record
    }
  }

  private walletReasonFor(type: CommissionType): WalletTxReason {
    switch (type) {
      case CommissionType.REFERRAL:
        return WalletTxReason.REFERRAL;
      case CommissionType.TEAM:
        return WalletTxReason.TEAM;
      case CommissionType.GLOBAL:
        return WalletTxReason.GLOBAL;
      case CommissionType.LOYALTY:
        return WalletTxReason.LOYALTY;
      default:
        return WalletTxReason.REFERRAL;
    }
  }

  private titleFor(type: CommissionType): string {
    switch (type) {
      case CommissionType.REFERRAL:
        return 'Referral Commission Earned';
      case CommissionType.TEAM:
        return 'Team Commission Earned';
      case CommissionType.GLOBAL:
        return 'Global Fund Bonus Earned';
      case CommissionType.LOYALTY:
        return 'Loyalty Bonus Earned';
      default:
        return 'Commission Credited';
    }
  }

  private bodyFor(saved: CommissionLedger, points?: number): string {
    const pts =
      points ??
      (typeof saved.meta?.points === 'number' ? saved.meta.points : null);
    const display =
      pts != null
        ? `${Math.trunc(Number(pts)).toLocaleString('en-US')} points`
        : `${Math.trunc(Number(saved.payoutAmount)).toLocaleString('en-US')} TWD`;
    switch (saved.type) {
      case CommissionType.REFERRAL: {
        const orderRef = saved.sourceOrderId
          ? `#${saved.sourceOrderId.slice(0, 8).toUpperCase()}`
          : 'a referred order';
        return `You earned ${display} in referral commission from order ${orderRef}.`;
      }
      case CommissionType.TEAM:
        return `You earned ${display} in team commission for the ${saved.periodYearMonth ?? ''} period.`;
      case CommissionType.GLOBAL:
        return `You earned ${display} from the global profit-sharing fund for the ${saved.periodYearMonth ?? ''} period.`;
      case CommissionType.LOYALTY:
        return `Congratulations! You completed 12 consecutive qualifying months and earned a ${display} loyalty bonus.`;
      default:
        return `You earned ${display}.`;
    }
  }

  private notificationTypeFor(type: CommissionType): NotificationType {
    switch (type) {
      case CommissionType.REFERRAL:
        return NotificationType.COMMISSION_REFERRAL_CREDITED;
      case CommissionType.TEAM:
        return NotificationType.COMMISSION_TEAM_CREDITED;
      case CommissionType.GLOBAL:
        return NotificationType.COMMISSION_GLOBAL_CREDITED;
      case CommissionType.LOYALTY:
        return NotificationType.COMMISSION_LOYALTY_CREDITED;
    }
  }

  async listForUser(
    userId: string,
    opts: { page: number; pageSize: number; type?: CommissionType },
  ) {
    const qb = this.ledger
      .createQueryBuilder('c')
      .where('c.beneficiary_user_id = :userId', { userId })
      // MQ-03: a clawback step that moved no points is bookkeeping for the export, not a line for the member
      .andWhere(`NOT (COALESCE(c.meta->>'reversal', '') = 'true' AND COALESCE(c.meta->>'points', '') = '0')`);
    if (opts.type) {
      qb.andWhere('c.type = :type', { type: opts.type });
    }
    qb.orderBy('c.created_at', 'DESC')
      .skip((opts.page - 1) * opts.pageSize)
      .take(opts.pageSize);
    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: opts.page, pageSize: opts.pageSize };
  }
}
