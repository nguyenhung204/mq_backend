import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  isCommissionPayoutHeld,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { CommissionAlreadyCreditedException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { FxService } from '../fx/fx.service';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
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
   * Idempotent reversal for a credited/pending commission tied to an order (REF-002).
   * PENDING → VOID (no wallet). CREDITED → VOID + reverse row + wallet debit.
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
      const reverseKey = `REVERSE:${original.idempotencyKey}`;
      const existing = await this.ledger.findOne({
        where: { idempotencyKey: reverseKey },
      });
      if (existing) {
        last = existing;
        continue;
      }

      if (original.status === CommissionLedgerStatus.PENDING) {
        original.status = CommissionLedgerStatus.VOID;
        original.meta = {
          ...(original.meta ?? {}),
          voidReason: 'order_refunded',
          reversedAt: new Date().toISOString(),
        };
        last = await this.ledger.save(original);
        continue;
      }

      // CREDITED: void original, create reverse row, debit wallet once
      last = await this.ledger.manager.transaction(async (em) => {
        const repo = em.getRepository(CommissionLedger);
        const locked = await repo.findOne({
          where: { id: original.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked || locked.status !== CommissionLedgerStatus.CREDITED) {
          const again = await repo.findOne({
            where: { idempotencyKey: reverseKey },
          });
          return again;
        }

        const existingRev = await repo.findOne({
          where: { idempotencyKey: reverseKey },
        });
        if (existingRev) return existingRev;

        locked.status = CommissionLedgerStatus.VOID;
        locked.meta = {
          ...(locked.meta ?? {}),
          voidReason: 'order_refunded',
          reversedAt: new Date().toISOString(),
        };
        await repo.save(locked);

        const reverseRow = await repo.save(
          repo.create({
            type: locked.type,
            beneficiaryUserId: locked.beneficiaryUserId,
            beneficiaryRank: locked.beneficiaryRank,
            sourceOrderId: locked.sourceOrderId,
            sourceBuyerId: locked.sourceBuyerId,
            branchRootUserId: locked.branchRootUserId,
            periodYearMonth: locked.periodYearMonth,
            baseAmount: locked.baseAmount,
            ratePercent: locked.ratePercent,
            payoutAmount: locked.payoutAmount,
            status: CommissionLedgerStatus.VOID,
            walletTxId: null,
            idempotencyKey: reverseKey,
            meta: {
              originalLedgerId: locked.id,
              reversal: true,
              voidReason: 'order_refunded',
            },
            creditedAt: null,
          }),
        );

        const amount = Number(locked.payoutAmount);
        if (amount > 0 && locked.walletTxId) {
          const tx = await this.walletLedger.debitAvailable(
            {
              userId: locked.beneficiaryUserId,
              amount: locked.payoutAmount,
              reason: this.walletReasonFor(locked.type),
              refType: 'commission_ledger_reverse',
              refId: reverseRow.id,
              meta: {
                originalLedgerId: locked.id,
                sourceOrderId: locked.sourceOrderId,
                reversal: true,
              },
            },
            em,
          );
          reverseRow.walletTxId = tx.id;
          reverseRow.meta = {
            ...(reverseRow.meta ?? {}),
            walletDebited: true,
          };
          return repo.save(reverseRow);
        }
        return reverseRow;
      });
    }
    return last;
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
      case CommissionType.LOYALTY:
        return `Congratulations! You completed 12 consecutive qualifying months and earned a ${display} loyalty bonus.`;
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
        return NotificationType.COMMISSION_LOYALTY_CREDITED;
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
