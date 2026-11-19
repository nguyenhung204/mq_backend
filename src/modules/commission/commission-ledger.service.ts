import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  isCommissionPayoutHeld,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { RmaStatus } from '../../common/constants/rma-status';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import {
  CommissionAlreadyCreditedException,
  WalletInsufficientBalanceException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { FxService } from '../fx/fx.service';
import { Order } from '../orders/entities/order.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { cumulativeShare, fromCents, toCents } from './refund-reversal-math';
import {
  convertCommissionTwdToPoints,
  resolvePointUsdValue,
} from './points-conversion';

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
}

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

/** Cumulative refund of an order: refundedCents of totalCents (C1-1). */
export interface RefundTarget {
  refundedCents: bigint;
  totalCents: bigint;
  /** Triggering RMA, for audit only (the target itself is state based). */
  rmaId?: string;
}

const FULL_REFUND: RefundTarget = { refundedCents: 1n, totalCents: 1n };

interface ReversalStep {
  ledgerId: string;
  sourceOrderId: string | null;
  type: CommissionType;
  rmaId?: string;
  refundedCents: number;
  totalCents: number;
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
    private readonly fxService: FxService,
    private readonly financeConfig: FinanceConfigService,
  ) {}

  async creditIdempotent(input: CreateCommissionInput): Promise<CommissionLedger> {
    const existing = await this.ledger.findOne({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      if (
        existing.status === CommissionLedgerStatus.CREDITED ||
        existing.status === CommissionLedgerStatus.PENDING
      ) {
        return existing;
      }
      throw new CommissionAlreadyCreditedException();
    }

    const amountTwd = Number(input.payoutAmount);
    if (!(amountTwd > 0)) {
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

    const pointsMeta = await this.buildPointsMeta(amountTwd);
    const hold = isCommissionPayoutHeld();
    const meta = {
      ...(input.meta ?? {}),
      ...pointsMeta,
      payoutHold: hold,
    };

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
          points: pointsMeta.points,
          reason: 'COMMISSION_PAYOUT_HOLD',
          idempotencyKey: pending.idempotencyKey,
        },
      });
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
          amount: pointsMeta.points.toFixed(2),
          reason,
          refType: 'commission_ledger',
          refId: pending.id,
          meta: {
            type: input.type,
            idempotencyKey: input.idempotencyKey,
            currency: 'PTS',
            payoutAmountTwd: amountTwd,
            points: pointsMeta.points,
            fxRateTwdUsd: pointsMeta.fxRateTwdUsd,
            pointUsdValue: pointsMeta.pointUsdValue,
          },
        },
        em,
      );

      pending.status = CommissionLedgerStatus.CREDITED;
      pending.walletTxId = tx.id;
      pending.creditedAt = new Date();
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
        points: pointsMeta.points,
        type: saved.type,
        idempotencyKey: saved.idempotencyKey,
        sourceOrderId: saved.sourceOrderId,
        periodYearMonth: saved.periodYearMonth,
      },
    });

    await this.notify.toUser(
      saved.beneficiaryUserId,
      this.titleFor(input.type),
      this.bodyFor(saved, pointsMeta.points),
      this.notificationTypeFor(input.type),
      { ledgerId: saved.id, amount: String(pointsMeta.points) },
    );

    return saved;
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
          const amountTwd = Number(locked.payoutAmount);
          const pointsMeta = await this.buildPointsMeta(
            amountTwd,
            locked.meta,
          );
          const tx = await this.walletLedger.credit(
            {
              userId: locked.beneficiaryUserId,
              amount: pointsMeta.points.toFixed(2),
              reason,
              refType: 'commission_ledger',
              refId: locked.id,
              meta: {
                type: locked.type,
                idempotencyKey: locked.idempotencyKey,
                flush: true,
                currency: 'PTS',
                payoutAmountTwd: amountTwd,
                points: pointsMeta.points,
                fxRateTwdUsd: pointsMeta.fxRateTwdUsd,
                pointUsdValue: pointsMeta.pointUsdValue,
              },
            },
            em,
          );
          locked.status = CommissionLedgerStatus.CREDITED;
          locked.walletTxId = tx.id;
          locked.creditedAt = new Date();
          locked.meta = {
            ...(locked.meta ?? {}),
            ...pointsMeta,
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
   * (REF-002 legacy entry point; kept for callers that mean "100%").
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
        this.reconcileLocked(em, original.id, FULL_REFUND),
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
   * C1-1: bring every active commission row of an order in line with what has
   * been refunded so far. State based and idempotent: the target is read from the
   * database (order total, completed RMA amounts, or REFUNDED = 100%), so a
   * duplicate or late trigger only ever finds nothing left to do. Called after a
   * refund completes (full or partial), after a commission is credited to an
   * already (partly) refunded order, and by the hourly sweep.
   *
   * Each row is reconciled in its own transaction under a pessimistic lock (see
   * reconcileLocked). A wallet shortfall FAILS CLOSED for that row only (parked,
   * retried by the sweep); other rows continue.
   *
   * Only rows with a source order are reached. TEAM / GLOBAL rows are period
   * aggregates without an order link: see pushback.md (no attribution rule yet).
   */
  async reconcileRefundForOrder(
    sourceOrderId: string,
    rmaId?: string,
  ): Promise<{ rows: number; reversed: number; parked: number }> {
    const target = await this.refundTargetFor(sourceOrderId);
    if (!target) return { rows: 0, reversed: 0, parked: 0 };
    const rows = await this.ledger.find({
      where: [
        { sourceOrderId, status: CommissionLedgerStatus.CREDITED },
        { sourceOrderId, status: CommissionLedgerStatus.PENDING },
      ],
    });
    let reversed = 0;
    let parked = 0;
    for (const row of rows) {
      const outcome = await this.ledger.manager.transaction((em) =>
        this.reconcileLocked(em, row.id, { ...target, rmaId }),
      );
      if (outcome.shortfall) {
        parked += 1;
        await this.reportReversalFailure(outcome.shortfall, sourceOrderId);
      } else if (outcome.step) {
        reversed += 1;
        this.auditReversalStep(outcome.step);
      }
    }
    return { rows: rows.length, reversed, parked };
  }

  /** Cumulative refunded cents / order total cents as stored right now; null = nothing refunded. */
  private async refundTargetFor(orderId: string): Promise<RefundTarget | null> {
    const manager = this.ledger.manager;
    const order = await manager
      .getRepository(Order)
      .findOne({ where: { id: orderId }, select: ['id', 'status', 'total'] });
    if (!order || order.total == null) return null;
    const total = toCents(order.total);
    if (total <= 0n) return order.status === OrderStatus.REFUNDED ? FULL_REFUND : null;
    if (order.status === OrderStatus.REFUNDED) {
      return { refundedCents: total, totalCents: total };
    }
    const sum = (await manager.query(
      `SELECT COALESCE(SUM(ROUND(refund_amount * 100)), 0)::text AS cents
         FROM rma_requests WHERE order_id = $1 AND status = $2`,
      [orderId, RmaStatus.COMPLETED],
    )) as Array<{ cents: string }>;
    let refunded = BigInt(sum[0]?.cents ?? '0');
    if (refunded <= 0n) return null;
    if (refunded > total) refunded = total;
    return { refundedCents: refunded, totalCents: total };
  }

  /**
   * Hourly sweep: any active row whose order has refunds not yet applied to it.
   * Covers wallet shortfalls (parked rows), lost events and commissions that were
   * credited after the refund. Rows are marked meta.refundAppliedCents when
   * reconciled, so a fully applied row never shows up here again.
   * Admins were already notified on the first failure, so retries only audit.
   */
  @Cron('17 * * * *')
  async retryPendingReversals(limit = 200): Promise<{ retried: number; reversed: number }> {
    const cap = Math.min(Math.max(limit, 1), 1000);
    const candidates = (await this.ledger.query(
      `SELECT c.id AS id, c.source_order_id AS "sourceOrderId"
         FROM commission_ledger c
         JOIN orders o ON o.id = c.source_order_id
        WHERE c.status IN ($1, $2)
          AND COALESCE((c.meta->>'refundAppliedCents')::bigint, 0) <
              CASE WHEN o.status = $3 THEN ROUND(o.total * 100)
                   ELSE COALESCE((SELECT SUM(ROUND(r.refund_amount * 100))
                                    FROM rma_requests r
                                   WHERE r.order_id = o.id AND r.status = $4), 0)
              END
        ORDER BY c.created_at ASC
        LIMIT $5`,
      [
        CommissionLedgerStatus.CREDITED,
        CommissionLedgerStatus.PENDING,
        OrderStatus.REFUNDED,
        RmaStatus.COMPLETED,
        cap,
      ],
    )) as Array<{ id: string; sourceOrderId: string }>;
    const targets = new Map<string, RefundTarget | null>();
    let reversed = 0;
    for (const row of candidates) {
      try {
        if (!targets.has(row.sourceOrderId)) {
          targets.set(row.sourceOrderId, await this.refundTargetFor(row.sourceOrderId));
        }
        const target = targets.get(row.sourceOrderId);
        if (!target) continue;
        const outcome = await this.ledger.manager.transaction((em) =>
          this.reconcileLocked(em, row.id, target),
        );
        if (outcome.shortfall) {
          // Audit rows are exempt from retention, so an hourly retry of a row
          // that stays stuck must not add one per hour: only on a state change.
          if (!outcome.shortfall.changed) continue;
          this.audit.error({
            action: 'commission.reversal.failed',
            outcome: 'failure',
            resourceType: 'commission_ledger',
            resourceId: row.id,
            reason: outcome.shortfall.reason,
            meta: {
              sourceOrderId: row.sourceOrderId,
              beneficiaryUserId: outcome.shortfall.beneficiaryUserId,
              points: outcome.shortfall.points,
              attempts: outcome.shortfall.attempts,
              retry: true,
            },
          });
        } else if (outcome.step) {
          reversed += 1;
          this.auditReversalStep(outcome.step, true);
        }
      } catch (err) {
        const reason = normalizeErrorText(err);
        // Same bounded-audit rule for unexpected errors: only when the
        // (normalised) error text differs from the one recorded on the row.
        // The check and the write happen under the row lock on the CURRENT
        // meta, never on the pre-lock snapshot, so a concurrent reversal
        // attempt's reversalPending/reversalAttempts are not overwritten.
        let first = true;
        try {
          first = await this.ledger.manager.transaction(async (em) => {
            const repo = em.getRepository(CommissionLedger);
            const locked = await repo.findOne({
              where: { id: row.id },
              lock: { mode: 'pessimistic_write' },
            });
            // a concurrent reversal may have finished (VOID) since the failure
            if (
              !locked ||
              locked.status === CommissionLedgerStatus.VOID
            ) {
              return false;
            }
            if (locked.meta?.reversalRetryError === reason) return false;
            locked.meta = { ...(locked.meta ?? {}), reversalRetryError: reason };
            await repo.save(locked);
            return true;
          });
        } catch {
          // cannot dedupe: audit this once rather than lose the signal
        }
        if (!first) continue;
        this.audit.error({
          action: 'commission.reversal.failed',
          outcome: 'failure',
          resourceType: 'commission_ledger',
          resourceId: row.id,
          reason,
          meta: { retry: true },
        });
      }
    }
    return { retried: candidates.length, reversed };
  }

  private auditReversalStep(step: ReversalStep, retry = false): void {
    this.audit.info({
      action: 'commission.reversal',
      outcome: 'success',
      resourceType: 'commission_ledger',
      resourceId: step.ledgerId,
      meta: {
        sourceOrderId: step.sourceOrderId,
        type: step.type,
        rmaId: step.rmaId ?? null,
        refundedCents: step.refundedCents,
        totalCents: step.totalCents,
        pointsReversed: step.pointsReversed,
        twdReduced: step.twdReduced,
        pending: step.wasPending,
        full: step.full,
        ...(retry ? { retry: true } : {}),
      },
    });
  }

  /**
   * Reconcile ONE row to the cumulative refund target, under a pessimistic lock
   * on the row. The row keeps its identity: a partial step reduces the TWD
   * amount (and, once credited, debits points) and records what was applied in
   * meta; the 100% step voids it and writes the reverse row, as before.
   *
   * Amounts: cumulative target = floor(gross x C / T) computed once per step
   * (BigInt); step = target - already applied, never a sum of floors, so the
   * total reversed over any sequence of partials is <= gross (INV-A/INV-B).
   * Points are debited as EXACT stored credited points (wallet tx amount), never
   * recomputed from TWD or the current rate. Replays find nothing to do
   * (refundAppliedCents >= C) or hit the unique step key.
   */
  private async reconcileLocked(
    em: EntityManager,
    originalId: string,
    target: RefundTarget,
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
    const full = refunded >= total;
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
    const applied = BigInt(Math.trunc(Number(m.refundAppliedCents ?? 0)));
    if (refunded <= applied && !m.reversalPending) return { row: null };
    if (refunded <= 0n) return { row: null };

    const grossTwd = BigInt(
      Math.trunc(Number(m.refundGrossTwdCents ?? Number(toCents(locked.payoutAmount)))),
    );
    const reducedTwd = BigInt(Math.trunc(Number(m.refundReducedTwdCents ?? 0)));
    const targetReducedTwd = cumulativeShare(grossTwd, refunded, total);
    const baseMeta: Record<string, unknown> = {
      ...m,
      refundGrossTwdCents: Number(grossTwd),
      refundTotalCents: Number(total),
    };

    if (locked.status === CommissionLedgerStatus.PENDING) {
      // Held row: nothing in the wallet yet, so cancel / reduce the TWD amount;
      // a later flush credits the reduced amount.
      const newReduced = targetReducedTwd > reducedTwd ? targetReducedTwd : reducedTwd;
      const remaining = grossTwd - newReduced;
      const voided = full || remaining <= 0n;
      locked.meta = {
        ...baseMeta,
        refundReducedTwdCents: Number(voided ? grossTwd : newReduced),
        refundAppliedCents: Number(refunded),
        ...(voided
          ? { voidReason: 'order_refunded', reversedAt: new Date().toISOString() }
          : {}),
      };
      locked.payoutAmount = fromCents(voided ? grossTwd : remaining);
      if (voided) locked.status = CommissionLedgerStatus.VOID;
      const saved = await repo.save(locked);
      return {
        row: saved,
        step: this.stepOf(saved, target, refunded, 0n, newReduced - reducedTwd, true, voided),
      };
    }

    // CREDITED: debit exactly the credited points, in proportion.
    const points = await this.creditedPoints(em, locked);
    if (points == null) {
      return this.markReversalPending(repo, locked, 'credited_points_unknown', null);
    }
    const pCents = toCents(points.toFixed(2));
    const debited = BigInt(Math.trunc(Number(m.refundDebitedPtsCents ?? 0)));
    // TWD already cut while the row was still held (before it was credited).
    const reducedAtCredit =
      m.refundDebitedPtsCents === undefined && m.refundReducedAtCreditCents === undefined
        ? reducedTwd
        : BigInt(Math.trunc(Number(m.refundReducedAtCreditCents ?? 0)));
    const basis = grossTwd - reducedAtCredit;
    const extraTwd = targetReducedTwd > reducedAtCredit ? targetReducedTwd - reducedAtCredit : 0n;
    const targetDebit =
      full || basis <= 0n || extraTwd >= basis
        ? pCents
        : cumulativeShare(pCents, extraTwd, basis);
    const delta = targetDebit > debited ? targetDebit - debited : 0n;

    const reverseId = randomUUID();
    let debitTxId: string | null = null;
    if (delta > 0n && locked.walletTxId) {
      try {
        const tx = await this.walletLedger.debitAvailable(
          {
            userId: locked.beneficiaryUserId,
            amount: fromCents(delta),
            reason: this.walletReasonFor(locked.type),
            refType: 'commission_ledger_reverse',
            refId: reverseId,
            meta: {
              originalLedgerId: locked.id,
              sourceOrderId: locked.sourceOrderId,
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
      } catch (err) {
        if (!(err instanceof WalletInsufficientBalanceException)) throw err;
        return this.markReversalPending(
          repo,
          locked,
          'insufficient_available_balance',
          Number(delta) / 100,
        );
      }
    }

    const keptMeta: Record<string, unknown> = { ...baseMeta };
    delete keptMeta.reversalPending;
    delete keptMeta.reversalPendingReason;
    delete keptMeta.reversalPendingAt;
    delete keptMeta.reversalRetryError;
    const newReduced = targetReducedTwd > reducedTwd ? targetReducedTwd : reducedTwd;
    locked.meta = {
      ...keptMeta,
      refundReducedTwdCents: Number(full ? grossTwd : newReduced),
      refundReducedAtCreditCents: Number(reducedAtCredit),
      refundDebitedPtsCents: Number(debited + delta),
      refundAppliedCents: Number(refunded),
      ...(full
        ? { voidReason: 'order_refunded', reversedAt: new Date().toISOString() }
        : {}),
    };
    // Reports sum CREDITED payouts: keep the row at the not yet refunded TWD amount.
    locked.payoutAmount = fromCents(full ? grossTwd : grossTwd - newReduced);
    if (full) locked.status = CommissionLedgerStatus.VOID;
    await repo.save(locked);

    let reverseRow: CommissionLedger | null = null;
    // Partial steps with nothing to debit leave no reverse row (nothing moved).
    if (full || delta > 0n) {
      const key =
        full && debited === 0n ? `REVERSE:${baseKey}` : `REVERSE:${baseKey}:C${refunded}`;
      reverseRow = await repo.save(
        repo.create({
          id: reverseId,
          type: locked.type,
          beneficiaryUserId: locked.beneficiaryUserId,
          beneficiaryRank: locked.beneficiaryRank,
          sourceOrderId: locked.sourceOrderId,
          sourceBuyerId: locked.sourceBuyerId,
          branchRootUserId: locked.branchRootUserId,
          periodYearMonth: locked.periodYearMonth,
          baseAmount: locked.baseAmount,
          ratePercent: locked.ratePercent,
          payoutAmount: full && debited === 0n ? fromCents(grossTwd) : fromCents(newReduced - reducedTwd),
          status: CommissionLedgerStatus.VOID,
          walletTxId: debitTxId,
          idempotencyKey: key,
          meta: {
            originalLedgerId: locked.id,
            reversal: true,
            voidReason: full ? 'order_refunded' : 'order_partially_refunded',
            points: Number(delta) / 100,
            refundedCents: Number(refunded),
            totalCents: Number(total),
            ...(target.rmaId ? { rmaId: target.rmaId } : {}),
            ...(debitTxId ? { walletDebited: true } : {}),
          },
          creditedAt: null,
        }),
      );
    }
    return {
      row: reverseRow ?? locked,
      step: this.stepOf(locked, target, refunded, delta, newReduced - reducedTwd, false, full),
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
      sourceOrderId: row.sourceOrderId,
      type: row.type,
      rmaId: target.rmaId,
      refundedCents: Number(refunded),
      totalCents: Number(target.totalCents),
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
        // Legacy (R1): only a historical PENDING row can reach here.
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
        ? `${Number(pts).toLocaleString('en-US')} points`
        : `${Number(saved.payoutAmount).toLocaleString('en-US')} TWD`;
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
      default:
        return `You earned ${display}.`;
    }
  }

  /**
   * Resolve TWD→USD rate (1 TWD = rates.USD) and convert commission to POINTS.
   * Reuses meta.fxRateTwdUsd when flushing a held row that already has conversion.
   */
  private async buildPointsMeta(
    amountTwd: number,
    existingMeta?: Record<string, unknown> | null,
  ): Promise<{
    payoutAmountTwd: number;
    points: number;
    fxRateTwdUsd: number;
    pointUsdValue: number;
    currency: 'PTS';
  }> {
    let rate =
      typeof existingMeta?.fxRateTwdUsd === 'number'
        ? existingMeta.fxRateTwdUsd
        : null;
    if (!(rate != null && rate > 0)) {
      const latest = await this.fxService.getLatestRates();
      rate = Number(latest.rates.USD);
    }
    if (!(rate > 0)) {
      throw new Error('Missing FX rate for USD (TWD base)');
    }
    const fromMeta = resolvePointUsdValue(existingMeta?.pointUsdValue);
    const pointUsdValue =
      existingMeta?.pointUsdValue != null && fromMeta > 0
        ? fromMeta
        : await this.financeConfig.getPointUsdValue();
    const points = convertCommissionTwdToPoints(
      amountTwd,
      rate,
      2,
      pointUsdValue,
    );
    return {
      payoutAmountTwd: amountTwd,
      points,
      fxRateTwdUsd: rate,
      pointUsdValue,
      currency: 'PTS',
    };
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
        // Legacy (R1): the dedicated notification type was removed.
        return NotificationType.COMMISSION_TEAM_CREDITED;
    }
  }

  async listForUser(
    userId: string,
    opts: { page: number; pageSize: number; type?: CommissionType },
  ) {
    const qb = this.ledger
      .createQueryBuilder('c')
      .where('c.beneficiary_user_id = :userId', { userId });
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
