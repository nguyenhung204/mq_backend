import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import {
  PayoutRequestStatus,
  WALLET_CURRENCY_PTS,
  WalletTxReason,
} from '../../common/constants/wallet.constants';
import {
  MlmUserPayoutInvalidStatusException,
  MlmUserPayoutNotFoundException,
} from '../../common/errors/domain.exceptions';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { assertMakerChecker } from '../../common/rbac/maker-checker';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { FxService } from '../fx/fx.service';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { convertPointsToTwd } from '../commission/points-conversion';
import { User } from '../users/entities/user.entity';
import {
  PayoutBankInfo,
  PayoutRequest,
} from './entities/payout-request.entity';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';
import { WalletPayoutGatewayStub } from './wallet-payout-gateway.stub';
import { WalletService } from './wallet.service';

@Injectable()
export class WalletPayoutService {
  constructor(
    @InjectRepository(PayoutRequest)
    private readonly payouts: Repository<PayoutRequest>,
    private readonly ledger: WalletLedgerService,
    private readonly walletService: WalletService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
    private readonly gateway: WalletPayoutGatewayStub,
    private readonly fx: FxService,
    private readonly financeConfig: FinanceConfigService,
  ) {}

  async create(
    actor: AuthUser,
    input: { amount: number; bankInfo: PayoutBankInfo; pin: string },
  ) {
    await this.walletService.assertPin(actor.id, input.pin);
    await this.ledger.ensureWallet(actor.id);

    const rates = await this.fx.getLatestRates();
    const fxUsd = Number(rates.rates.USD);
    const points = Number(input.amount);
    const pointUsdValue = await this.financeConfig.getPointUsdValue();
    const fiatTwd = convertPointsToTwd(points, fxUsd, 2, pointUsdValue);

    return this.payouts.manager.transaction(async (em) => {
      const request = em.getRepository(PayoutRequest).create({
        userId: actor.id,
        amount: points.toFixed(2),
        currency: WALLET_CURRENCY_PTS,
        fiatAmount: fiatTwd.toFixed(2),
        bankInfo: input.bankInfo,
        status: PayoutRequestStatus.PENDING,
        createdByPinVerified: true,
        rejectionReason: null,
        reviewedByUserId: null,
        reviewedAt: null,
        processedByUserId: null,
        processedAt: null,
        gatewayRef: null,
      });
      const saved = await em.getRepository(PayoutRequest).save(request);

      await this.ledger.debitAvailable(
        {
          userId: actor.id,
          amount: saved.amount,
          reason: WalletTxReason.WITHDRAW_FREEZE,
          refType: 'payout_request',
          refId: saved.id,
          freeze: true,
          meta: {
            currency: 'PTS',
            fiatAmountTwd: fiatTwd,
            fxRateTwdUsd: fxUsd,
            pointUsdValue,
          },
        },
        em,
      );

      return saved;
    }).then(async (saved) => {
      this.audit.info({
        action: 'wallet.withdraw.create',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'payout_request',
        resourceId: saved.id,
        meta: {
          amountPts: saved.amount,
          fiatAmountTwd: saved.fiatAmount,
          fxRateTwdUsd: fxUsd,
        },
      });

      await Promise.all([
        this.notify.toUser(
          actor.id,
          'Withdrawal requested',
          `Your withdrawal of ${saved.amount} points (≈ ${saved.fiatAmount} TWD) is pending review.`,
          NotificationType.WALLET_WITHDRAW_REQUESTED,
          { payoutId: saved.id, userId: actor.id },
        ),
        this.notify.toPayoutStaff(
          'New wallet withdrawal',
          `User ${actor.email ?? actor.id} requested ${saved.amount} points ≈ ${saved.fiatAmount} TWD (id ${saved.id}).`,
          NotificationType.WALLET_WITHDRAW_NEW,
          { payoutId: saved.id, userId: actor.id },
        ),
      ]);

      return {
        message: 'Withdrawal requested',
        data: this.toDto(saved),
      };
    });
  }

  async listMine(
    userId: string,
    filter: PaginationInput & { status?: PayoutRequestStatus },
  ): Promise<PaginatedResult<ReturnType<WalletPayoutService['toDto']>>> {
    return this.listAdmin({ ...filter, userId });
  }

  async listAdmin(
    filter: PaginationInput & { status?: PayoutRequestStatus; userId?: string; q?: string },
  ): Promise<PaginatedResult<ReturnType<WalletPayoutService['toDto']>>> {
    const qb = this.payouts.createQueryBuilder('p');
    if (filter.status) {
      qb.andWhere('p.status = :status', { status: filter.status });
    }
    if (filter.userId) {
      qb.andWhere('p.user_id = :userId', { userId: filter.userId });
    }
    if (filter.q?.trim()) {
      const term = `%${filter.q.trim()}%`;
      qb.innerJoin(User, 'u', 'u.id = p.user_id')
        .andWhere(
          '(u.full_name ILIKE :term OR u.email ILIKE :term)',
          { term },
        );
    }
    const { skip, take } = getSkipTake(filter);
    qb.orderBy('p.created_at', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return {
      items: items.map((i) => this.toDto(i)),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  /** Own request only — wrong owner looks like not found. */
  async getMine(userId: string, payoutId: string) {
    const payout = await this.payouts.findOne({
      where: { id: payoutId, userId },
    });
    if (!payout) throw new MlmUserPayoutNotFoundException();
    return this.toDto(payout);
  }

  async getAdmin(payoutId: string) {
    const payout = await this.findOrFail(payoutId);
    return this.toDto(payout);
  }

  async approve(actor: AuthUser, payoutId: string) {
    const payout = await this.findOrFail(payoutId);
    const { selfApproved } = assertMakerChecker(actor, payout.userId);
    if (payout.status !== PayoutRequestStatus.PENDING) {
      throw new MlmUserPayoutInvalidStatusException();
    }
    payout.status = PayoutRequestStatus.APPROVED;
    payout.reviewedByUserId = actor.id;
    payout.reviewedAt = new Date();
    const saved = await this.payouts.save(payout);

    this.audit.info({
      action: 'admin.wallet.payout.approve',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'payout_request',
      resourceId: saved.id,
      meta: { userId: saved.userId, amount: saved.amount, selfApproved },
    });
    await this.notify.toUser(
      saved.userId,
      'Withdrawal approved',
      `Your withdrawal of ${saved.amount} points was approved and will be processed.`,
      NotificationType.WALLET_WITHDRAW_APPROVED,
      { payoutId: saved.id, userId: saved.userId },
    );
    await this.notify.toPayoutStaff(
      'Withdrawal approved',
      `Payout ${saved.id} (${saved.amount} points ≈ ${saved.fiatAmount ?? '—'} TWD) approved by ${actor.email}.`,
      NotificationType.WALLET_WITHDRAW_STAFF_APPROVED,
      { payoutId: saved.id, userId: saved.userId },
    );

    return { message: 'Payout approved', data: this.toDto(saved) };
  }

  async reject(actor: AuthUser, payoutId: string, reason: string) {
    const payout = await this.findOrFail(payoutId);
    const { selfApproved } = assertMakerChecker(actor, payout.userId);
    if (payout.status !== PayoutRequestStatus.PENDING) {
      throw new MlmUserPayoutInvalidStatusException();
    }

    return this.payouts.manager.transaction(async (em) => {
      const locked = await em
        .getRepository(PayoutRequest)
        .createQueryBuilder('p')
        .setLock('pessimistic_write')
        .where('p.id = :id', { id: payoutId })
        .getOne();
      if (!locked || locked.status !== PayoutRequestStatus.PENDING) {
        throw new MlmUserPayoutInvalidStatusException();
      }
      locked.status = PayoutRequestStatus.REJECTED;
      locked.rejectionReason = reason;
      locked.reviewedByUserId = actor.id;
      locked.reviewedAt = new Date();
      await em.getRepository(PayoutRequest).save(locked);
      await this.ledger.releaseFrozen(
        {
          userId: locked.userId,
          amount: locked.amount,
          reason: WalletTxReason.WITHDRAW_RELEASE,
          refType: 'payout_request',
          refId: locked.id,
        },
        em,
      );
      return locked;
    }).then(async (locked) => {
      this.audit.info({
        action: 'admin.wallet.payout.reject',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'payout_request',
        resourceId: locked.id,
        reason,
        meta: { userId: locked.userId, amount: locked.amount, selfApproved },
      });
      await this.notify.toUser(
        locked.userId,
        'Withdrawal rejected',
        `Your withdrawal of ${locked.amount} points was rejected. Reason: ${reason}. Funds were returned to available balance.`,
        NotificationType.WALLET_WITHDRAW_REJECTED,
        { payoutId: locked.id, userId: locked.userId },
      );
      await this.notify.toPayoutStaff(
        'Withdrawal rejected',
        `Payout ${locked.id} (${locked.amount} points) rejected by ${actor.email}.`,
        NotificationType.WALLET_WITHDRAW_STAFF_REJECTED,
        { payoutId: locked.id, userId: locked.userId },
      );
      return { message: 'Payout rejected', data: this.toDto(locked) };
    });
  }

  async process(actor: AuthUser, payoutId: string) {
    const payout = await this.findOrFail(payoutId);
    if (payout.status !== PayoutRequestStatus.APPROVED) {
      throw new MlmUserPayoutInvalidStatusException(
        'Payout must be APPROVED before process',
      );
    }

    const gatewayResult = await this.gateway.transfer({
      payoutId: payout.id,
      amount: payout.amount,
      userId: payout.userId,
    });

    return this.payouts.manager.transaction(async (em) => {
      const locked = await em
        .getRepository(PayoutRequest)
        .createQueryBuilder('p')
        .setLock('pessimistic_write')
        .where('p.id = :id', { id: payoutId })
        .getOne();
      if (!locked || locked.status !== PayoutRequestStatus.APPROVED) {
        throw new MlmUserPayoutInvalidStatusException(
          'Payout must be APPROVED before process',
        );
      }

      if (!gatewayResult.success) {
        locked.status = PayoutRequestStatus.PAY_FAILED;
        locked.processedByUserId = actor.id;
        locked.processedAt = new Date();
        locked.rejectionReason = gatewayResult.error;
        locked.gatewayRef = null;
        await em.getRepository(PayoutRequest).save(locked);
        await this.ledger.releaseFrozen(
          {
            userId: locked.userId,
            amount: locked.amount,
            reason: WalletTxReason.WITHDRAW_RELEASE,
            refType: 'payout_request',
            refId: locked.id,
            meta: { payFailed: true, error: gatewayResult.error },
          },
          em,
        );
        return { kind: 'failed' as const, locked, error: gatewayResult.error };
      }

      locked.status = PayoutRequestStatus.COMPLETED;
      locked.processedByUserId = actor.id;
      locked.processedAt = new Date();
      locked.gatewayRef = gatewayResult.gatewayRef;
      await em.getRepository(PayoutRequest).save(locked);
      await this.ledger.completeFrozen(
        {
          userId: locked.userId,
          amount: locked.amount,
          reason: WalletTxReason.WITHDRAW_COMPLETE,
          refType: 'payout_request',
          refId: locked.id,
          meta: { gatewayRef: gatewayResult.gatewayRef },
        },
        em,
      );
      return { kind: 'ok' as const, locked };
    }).then(async (result) => {
      if (result.kind === 'failed') {
        this.audit.error({
          action: 'admin.wallet.payout.process',
          outcome: 'failure',
          actorId: actor.id,
          actorEmail: actor.email,
          resourceType: 'payout_request',
          resourceId: result.locked.id,
          reason: result.error,
          meta: {
            userId: result.locked.userId,
            amount: result.locked.amount,
            status: PayoutRequestStatus.PAY_FAILED,
          },
        });
        await Promise.all([
          this.notify.toUser(
            result.locked.userId,
            'Withdrawal payment failed',
            `Bank transfer failed for ${result.locked.amount} points. Funds were returned to available balance.`,
            NotificationType.WALLET_WITHDRAW_PAY_FAILED,
            { payoutId: result.locked.id, userId: result.locked.userId },
          ),
          this.notify.toPayoutStaff(
            'Withdrawal PAY_FAILED',
            `Payout ${result.locked.id} failed: ${result.error}`,
            NotificationType.WALLET_WITHDRAW_STAFF_PAY_FAILED,
            { payoutId: result.locked.id, userId: result.locked.userId },
          ),
        ]);
        return {
          message: 'Payout payment failed',
          data: this.toDto(result.locked),
        };
      }

      this.audit.info({
        action: 'admin.wallet.payout.process',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'payout_request',
        resourceId: result.locked.id,
        meta: {
          userId: result.locked.userId,
          amount: result.locked.amount,
          gatewayRef: result.locked.gatewayRef,
        },
      });
      await Promise.all([
        this.notify.toUser(
          result.locked.userId,
          'Withdrawal completed',
          `Your withdrawal of ${result.locked.amount} points (≈ ${result.locked.fiatAmount ?? '—'} TWD) was paid out (ref ${result.locked.gatewayRef}).`,
          NotificationType.WALLET_WITHDRAW_COMPLETED,
          { payoutId: result.locked.id, userId: result.locked.userId },
        ),
        this.notify.toPayoutStaff(
          'Withdrawal processed',
          `Payout ${result.locked.id} completed (ref ${result.locked.gatewayRef}).`,
          NotificationType.WALLET_WITHDRAW_STAFF_PROCESSED,
          { payoutId: result.locked.id, userId: result.locked.userId },
        ),
      ]);
      return { message: 'Payout processed', data: this.toDto(result.locked) };
    });
  }

  private async findOrFail(id: string): Promise<PayoutRequest> {
    const payout = await this.payouts.findOne({ where: { id } });
    if (!payout) throw new MlmUserPayoutNotFoundException();
    return payout;
  }

  toDto(p: PayoutRequest) {
    return {
      id: p.id,
      userId: p.userId,
      amount: p.amount,
      currency: p.currency,
      fiatAmount: p.fiatAmount,
      bankInfo: p.bankInfo,
      status: p.status,
      rejectionReason: p.rejectionReason,
      createdByPinVerified: p.createdByPinVerified,
      reviewedByUserId: p.reviewedByUserId,
      reviewedAt: p.reviewedAt,
      processedByUserId: p.processedByUserId,
      processedAt: p.processedAt,
      gatewayRef: p.gatewayRef,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }
}
