import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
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
      if (existing.status === CommissionLedgerStatus.CREDITED) {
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
        meta: input.meta ?? null,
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
      `+${saved.payoutAmount} TWD credited to your wallet (${input.type}).`,
      this.notificationTypeFor(input.type),
      { ledgerId: saved.id, amount: saved.payoutAmount },
    );

    if (
      input.type === CommissionType.REFERRAL &&
      input.sourceBuyerId &&
      input.sourceBuyerId !== input.beneficiaryUserId
    ) {
      await this.notify.toUser(
        input.sourceBuyerId,
        'Referral bonus triggered',
        `Your delivered order credited ${saved.payoutAmount} TWD referral commission to your upline.`,
        NotificationType.COMMISSION_REFERRAL_TRIGGERED,
        { ledgerId: saved.id, amount: saved.payoutAmount },
      );
    }

    return saved;
  }

  private titleFor(type: CommissionType): string {
    switch (type) {
      case CommissionType.REFERRAL:
        return 'Referral commission credited';
      case CommissionType.TEAM:
        return 'Team commission credited';
      case CommissionType.GLOBAL:
        return 'Global bonus credited';
      case CommissionType.LOYALTY:
        return 'Loyalty bonus credited';
      default:
        return 'Commission credited';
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
