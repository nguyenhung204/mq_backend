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
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedger } from './entities/commission-ledger.entity';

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

    const amount = Number(input.payoutAmount);
    if (!(amount > 0)) {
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

    const hold = isCommissionPayoutHeld();
    const meta = {
      ...(input.meta ?? {}),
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
          payoutAmount: amount.toFixed(2),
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
        payoutAmount: amount.toFixed(2),
        status: CommissionLedgerStatus.PENDING,
        walletTxId: null,
        idempotencyKey: input.idempotencyKey,
        meta,
        creditedAt: null,
      });
      const pending = await em.getRepository(CommissionLedger).save(row);

      const reason =
        input.type === CommissionType.REFERRAL
          ? WalletTxReason.REFERRAL
          : input.type === CommissionType.TEAM
            ? WalletTxReason.TEAM
            : input.type === CommissionType.GLOBAL
              ? WalletTxReason.GLOBAL
              : WalletTxReason.LOYALTY;

      const tx = await this.walletLedger.credit(
        {
          userId: input.beneficiaryUserId,
          amount: pending.payoutAmount,
          reason,
          refType: 'commission_ledger',
          refId: pending.id,
          meta: { type: input.type, idempotencyKey: input.idempotencyKey },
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
        type: saved.type,
        idempotencyKey: saved.idempotencyKey,
        sourceOrderId: saved.sourceOrderId,
        periodYearMonth: saved.periodYearMonth,
      },
    });

    await this.notify.toUser(
      saved.beneficiaryUserId,
      this.titleFor(input.type),
      this.bodyFor(saved),
      this.notificationTypeFor(input.type),
      { ledgerId: saved.id, amount: saved.payoutAmount },
    );

    return saved;
  }

  /**
   * Idempotent reversal for a credited/pending commission tied to an order (REF-002).
   * Creates a VOID marker keyed by REVERSE:<originalKey>; does not invent amounts.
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

      // CREDITED: mark void + record reverse row for audit (wallet debit left to ops hold)
      original.status = CommissionLedgerStatus.VOID;
      original.meta = {
        ...(original.meta ?? {}),
        voidReason: 'order_refunded',
        reversedAt: new Date().toISOString(),
      };
      await this.ledger.save(original);

      last = await this.ledger.save(
        this.ledger.create({
          type: original.type,
          beneficiaryUserId: original.beneficiaryUserId,
          beneficiaryRank: original.beneficiaryRank,
          sourceOrderId: original.sourceOrderId,
          sourceBuyerId: original.sourceBuyerId,
          branchRootUserId: original.branchRootUserId,
          periodYearMonth: original.periodYearMonth,
          baseAmount: original.baseAmount,
          ratePercent: original.ratePercent,
          payoutAmount: original.payoutAmount,
          status: CommissionLedgerStatus.VOID,
          walletTxId: null,
          idempotencyKey: reverseKey,
          meta: {
            originalLedgerId: original.id,
            reversal: true,
            voidReason: 'order_refunded',
          },
          creditedAt: null,
        }),
      );
    }
    return last;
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

  private bodyFor(saved: CommissionLedger): string {
    const amount = Number(saved.payoutAmount).toLocaleString('en-US');
    switch (saved.type) {
      case CommissionType.REFERRAL: {
        const orderRef = saved.sourceOrderId
          ? `#${saved.sourceOrderId.slice(0, 8).toUpperCase()}`
          : 'a referred order';
        return `You earned ${amount} TWD in referral commission from order ${orderRef}.`;
      }
      case CommissionType.TEAM:
        return `You earned ${amount} TWD in team commission for the ${saved.periodYearMonth ?? ''} period.`;
      case CommissionType.GLOBAL:
        return `You earned ${amount} TWD from the global profit-sharing fund for the ${saved.periodYearMonth ?? ''} period.`;
      case CommissionType.LOYALTY:
        return `Congratulations! You completed 12 consecutive qualifying months and earned a ${amount} TWD loyalty bonus.`;
      default:
        return `You earned ${amount} TWD.`;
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
