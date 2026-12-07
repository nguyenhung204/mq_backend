import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import {
  PayoutRequestStatus,
  WALLET_CURRENCY_PTS,
  WalletTxReason,
} from '../../common/constants/wallet.constants';
import {
  MlmUserPayoutInvalidStatusException,
  MlmUserPayoutNotFoundException,
  PayoutGatewayRefRequiredException,
  PayoutPaidCannotFailException,
  PayoutSentToBankCannotFailException,
  WalletAmountInvalidException,
  WalletAmountTooLargeException,
  WalletNegativeBalanceException,
} from '../../common/errors/domain.exceptions';
import {
  centsBigIntToString,
  parseDecimalToCentsBigInt,
} from '../../common/money/money.util';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { assertMakerChecker } from '../../common/rbac/maker-checker';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { User } from '../users/entities/user.entity';
import {
  PayoutBankInfo,
  PayoutRequest,
} from './entities/payout-request.entity';
import { PayoutResolveOutcome } from './dto/wallet.dto';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';
import { WalletPayoutGatewayStub } from './wallet-payout-gateway.stub';
import { WalletService } from './wallet.service';
import { WithdrawPolicy } from './withdraw-policy';
import { wholeText } from '../../common/money/money.util';

type ProcessResult =
  | { kind: 'ok'; locked: PayoutRequest }
  | { kind: 'failed'; locked: PayoutRequest; error: string }
  | { kind: 'unreconciled'; locked: PayoutRequest; error: string }
  | {
      kind: 'paid_after_resolve';
      locked: PayoutRequest;
      error: string;
      gatewayRef: string;
    };

/** Shown to the payout owner for PAY_FAILED rows (funds were returned). */
export const PAY_FAILED_PUBLIC_REASON =
  'The bank transfer could not be completed. Your points were returned to your available balance.';

/** Shown to the payout owner for PAID_UNRECONCILED rows. */
export const UNRECONCILED_PUBLIC_REASON =
  'Your withdrawal was sent and is being reconciled by our team.';

/** numeric(14,2) holds values below 10^12. */
const MAX_FIAT_EXCLUSIVE = 1e12;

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
    private readonly policy: WithdrawPolicy,
  ) {}

  async create(
    actor: AuthUser,
    input: { amount: number | string; bankInfo: PayoutBankInfo; pin: string },
  ) {
    // MQ-04: refused before the PIN check, so a blocked attempt does not spend PIN tries (the ledger guards the race)
    const own = await this.ledger.ensureWallet(actor.id);
    if (own?.availableBalance?.startsWith('-')) throw new WalletNegativeBalanceException();
    // MQ-05: the amount and frequency rules, before the PIN check for the same reason
    const amountCents = parseDecimalToCentsBigInt(input.amount, 2);
    if (amountCents <= 0n) {
      throw new WalletAmountInvalidException();
    }
    await this.policy.assertAllowed(actor.id, amountCents);
    await this.walletService.assertPin(actor.id, input.pin);

    const amountStr = centsBigIntToString(amountCents, 2);
    // 1 point = 1 TWD: the TWD to transfer is the number of points
    const fiatTwd = Number(amountStr);
    // payout_requests.fiat_amount is numeric(14,2): reject before any write instead of a 500
    if (!Number.isFinite(fiatTwd) || fiatTwd >= MAX_FIAT_EXCLUSIVE) {
      throw new WalletAmountTooLargeException();
    }

    return this.payouts.manager.transaction(async (em) => {
      await this.policy.lockAndAssertFrequency(actor.id, em);
      const request = em.getRepository(PayoutRequest).create({
        userId: actor.id,
        amount: amountStr,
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
        },
      });

      await Promise.all([
        this.notify.toUser(
          actor.id,
          'Withdrawal requested',
          `Your withdrawal of ${wholeText(saved.amount)} points (= ${wholeText(saved.fiatAmount)} TWD) is pending review.`,
          NotificationType.WALLET_WITHDRAW_REQUESTED,
          { payoutId: saved.id, userId: actor.id },
        ),
        this.notify.toPayoutStaff(
          'New wallet withdrawal',
          `User ${actor.email ?? actor.id} requested ${wholeText(saved.amount)} points = ${wholeText(saved.fiatAmount)} TWD (id ${saved.id}).`,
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

  withdrawRules(userId: string) {
    return this.policy.rules(userId);
  }

  async listMine(
    userId: string,
    filter: PaginationInput & { status?: PayoutRequestStatus },
  ): Promise<PaginatedResult<ReturnType<WalletPayoutService['toDto']>>> {
    return this.listAdmin({ ...filter, userId });
  }

  async listAdmin(
    filter: PaginationInput & { status?: PayoutRequestStatus; userId?: string; q?: string },
  ): Promise<PaginatedResult<ReturnType<WalletPayoutService['toDto']> & { walletBalance: string | null }>> {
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
    qb.orderBy('p.createdAt', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return {
      items: await this.withBalances(items),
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
    return (await this.withBalances([payout]))[0];
  }

  /** MQ-13: the approval screens warn when the member's available balance is below zero. */
  private async withBalances(items: PayoutRequest[]) {
    const rows: Array<{ user_id: string; available_balance: string }> = items.length
      ? await this.payouts.manager.query(`SELECT user_id, available_balance::text AS available_balance FROM wallets WHERE user_id = ANY($1)`, [
          items.map((i) => i.userId),
        ])
      : [];
    const balance = new Map(rows.map((r) => [r.user_id, r.available_balance]));
    return items.map((i) => ({ ...this.toDto(i), walletBalance: balance.get(i.userId) ?? null }));
  }

  async approve(actor: AuthUser, payoutId: string) {
    const payout = await this.findOrFail(payoutId);
    const { selfApproved } = assertMakerChecker(actor, payout.userId);

    // M7: same row lock + status re-check as reject(); a stale approve can no
    // longer overwrite REJECTED/APPROVED/COMPLETED.
    const saved = await this.payouts.manager.transaction(async (em) => {
      const locked = await this.lockPayout(em, payoutId);
      if (!locked || locked.status !== PayoutRequestStatus.PENDING) {
        throw new MlmUserPayoutInvalidStatusException();
      }
      locked.status = PayoutRequestStatus.APPROVED;
      locked.reviewedByUserId = actor.id;
      locked.reviewedAt = new Date();
      return em.getRepository(PayoutRequest).save(locked);
    });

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
      `Your withdrawal of ${wholeText(saved.amount)} points was approved and will be processed.`,
      NotificationType.WALLET_WITHDRAW_APPROVED,
      { payoutId: saved.id, userId: saved.userId },
    );
    await this.notify.toPayoutStaff(
      'Withdrawal approved',
      `Payout ${saved.id} (${wholeText(saved.amount)} points = ${wholeText(saved.fiatAmount ?? '—')} TWD) approved by ${actor.email}.`,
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
      const locked = await this.lockPayout(em, payoutId);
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
        `Your withdrawal of ${wholeText(locked.amount)} points was rejected. Reason: ${reason}. Funds were returned to available balance.`,
        NotificationType.WALLET_WITHDRAW_REJECTED,
        { payoutId: locked.id, userId: locked.userId },
      );
      await this.notify.toPayoutStaff(
        'Withdrawal rejected',
        `Payout ${locked.id} (${wholeText(locked.amount)} points) rejected by ${actor.email}.`,
        NotificationType.WALLET_WITHDRAW_STAFF_REJECTED,
        { payoutId: locked.id, userId: locked.userId },
      );
      return { message: 'Payout rejected', data: this.toDto(locked) };
    });
  }

  /**
   * MQ-14: the person paying tried the transfer and the bank refused it. Only an APPROVED request, which the system
   * never sent anywhere: the points go back and the request does not count in the withdrawal limits.
   */
  async transferFailed(actor: AuthUser, payoutId: string, reason: string) {
    const payout = await this.findOrFail(payoutId);
    const { selfApproved } = assertMakerChecker(actor, payout.userId);
    const locked = await this.payouts.manager.transaction(async (em) => {
      const row = await this.lockPayout(em, payoutId);
      if (!row || row.status !== PayoutRequestStatus.APPROVED) {
        throw new MlmUserPayoutInvalidStatusException('Only an APPROVED payout can be marked as a failed transfer');
      }
      row.status = PayoutRequestStatus.PAY_FAILED;
      row.rejectionReason = reason;
      row.processedByUserId = actor.id;
      row.processedAt = new Date();
      await em.getRepository(PayoutRequest).save(row);
      await this.ledger.releaseFrozen(
        {
          userId: row.userId,
          amount: row.amount,
          reason: WalletTxReason.WITHDRAW_RELEASE,
          refType: 'payout_request',
          refId: row.id,
          meta: { payFailed: true },
        },
        em,
      );
      return row;
    });

    this.audit.info({
      action: 'admin.wallet.payout.transfer_failed',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'payout_request',
      resourceId: locked.id,
      reason,
      meta: { userId: locked.userId, amount: locked.amount, selfApproved },
    });
    const notify = this.guardedNotify(actor, locked.id);
    await notify.toUser(
      locked.userId,
      'Withdrawal payment failed',
      `Bank transfer failed for ${wholeText(locked.amount)} points. Reason: ${reason}. Funds were returned to available balance.`,
      NotificationType.WALLET_WITHDRAW_PAY_FAILED,
      { payoutId: locked.id, userId: locked.userId },
    );
    return { message: 'Payout marked as failed', data: this.toDto(locked) };
  }

  /**
   * M6. Exactly-once payout:
   *  1. lock the row and claim APPROVED -> PROCESSING (committed) BEFORE any
   *     gateway call, so a concurrent/repeated process() gets 409 and never
   *     reaches the gateway; a crash after the claim leaves PROCESSING (frozen
   *     funds stay frozen, reconcile manually) instead of re-sendable APPROVED.
   *  2. call the gateway outside any DB transaction.
   *  3. settle the wallet in a second transaction.
   *  4. if settlement fails AFTER gateway success, persist PAID_UNRECONCILED +
   *     gatewayRef in its own transaction and audit it (money-out is never
   *     left without a record).
   */
  async process(actor: AuthUser, payoutId: string) {
    const claimed = await this.payouts.manager.transaction(async (em) => {
      const locked = await this.lockPayout(em, payoutId);
      if (!locked) throw new MlmUserPayoutNotFoundException();
      if (locked.status !== PayoutRequestStatus.APPROVED) {
        throw new MlmUserPayoutInvalidStatusException(
          'Payout must be APPROVED before process',
        );
      }
      const fiat = Number(locked.fiatAmount);
      if (!(fiat > 0)) {
        throw new MlmUserPayoutInvalidStatusException(
          'Payout has no fiat amount to transfer',
        );
      }
      locked.status = PayoutRequestStatus.PROCESSING;
      locked.processedByUserId = actor.id;
      locked.processedAt = new Date();
      await em.getRepository(PayoutRequest).save(locked);
      return locked;
    });

    let gatewayResult: Awaited<ReturnType<WalletPayoutGatewayStub['transfer']>>;
    try {
      gatewayResult = await this.gateway.transfer({
        payoutId: claimed.id,
        userId: claimed.userId,
        amountPts: claimed.amount,
        fiatAmountTwd: claimed.fiatAmount as string,
      });
    } catch (err) {
      // Outcome unknown (e.g. timeout): the money may have left. Stay PROCESSING
      // (frozen funds intact, not re-sendable) and leave a record for ops.
      this.audit.error({
        action: 'admin.wallet.payout.process',
        outcome: 'failure',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'payout_request',
        resourceId: claimed.id,
        reason: err instanceof Error ? err.message : String(err),
        meta: { stage: 'gateway_exception_outcome_unknown' },
      });
      await this.notify.toPayoutStaff(
        'Withdrawal PROCESSING needs check',
        `Payout ${claimed.id}: gateway call failed with unknown outcome; verify with the bank before any retry.`,
        NotificationType.WALLET_WITHDRAW_STAFF_PAY_FAILED,
        { payoutId: claimed.id, userId: claimed.userId },
      );
      throw err;
    }

    let result: ProcessResult;
    try {
      result = await this.payouts.manager.transaction(async (em) => {
        const locked = await this.lockPayout(em, payoutId);
        if (!locked || locked.status !== PayoutRequestStatus.PROCESSING) {
          throw new MlmUserPayoutInvalidStatusException(
            'Payout is no longer PROCESSING',
          );
        }

        if (!gatewayResult.success) {
          locked.status = PayoutRequestStatus.PAY_FAILED;
          locked.processedByUserId = actor.id;
          locked.processedAt = new Date();
          // Owner-visible: generic. The gateway text is in the audit row and
          // the staff notification (result.error).
          locked.rejectionReason = PAY_FAILED_PUBLIC_REASON;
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
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (!gatewayResult.success) {
        // Nothing was sent; row stays PROCESSING (frozen funds intact) for retry-by-ops.
        this.audit.error({
          action: 'admin.wallet.payout.process',
          outcome: 'failure',
          actorId: actor.id,
          actorEmail: actor.email,
          resourceType: 'payout_request',
          resourceId: payoutId,
          reason,
          meta: { stage: 'release_after_gateway_failure' },
        });
        throw err;
      }
      result = await this.recordUnreconciled(
        actor,
        payoutId,
        gatewayResult.gatewayRef,
        reason,
      );
    }

    return this.finishProcess(actor, result);
  }

  /**
   * Ops closure of a payout stuck in PROCESSING (crash / gateway timeout) or
   * PAID_UNRECONCILED (money sent, wallet settlement failed), after the bank
   * has been checked by a human. Direct SUPER_ADMIN action (PROCESS_PAYOUT),
   * not an approval step.
   *  - COMPLETED: money did leave -> completeFrozen, status COMPLETED.
   *  - FAILED: refused (409) for every row this method can reach: PROCESSING
   *    (sent / in flight / unknown) and PAID_UNRECONCILED. See L1 below.
   * Row-locked and idempotent: repeating the same outcome on an already
   * resolved row returns it unchanged (no second ledger move, no second
   * notification); the opposite outcome on a resolved row is a 409.
   */
  async resolve(
    actor: AuthUser,
    payoutId: string,
    input: { outcome: PayoutResolveOutcome; gatewayRef?: string; note: string },
  ) {
    const existing = await this.findOrFail(payoutId);
    const { selfApproved } = assertMakerChecker(actor, existing.userId);
    const note = input.note.trim();
    const gatewayRefIn = input.gatewayRef?.trim() || undefined;
    if (note.length < 3) {
      throw new BadRequestException('note must be at least 3 characters');
    }

    const target =
      input.outcome === 'COMPLETED'
        ? PayoutRequestStatus.COMPLETED
        : PayoutRequestStatus.PAY_FAILED;

    const outcome = await this.payouts.manager.transaction(async (em) => {
      const locked = await this.lockPayout(em, payoutId);
      if (!locked) throw new MlmUserPayoutNotFoundException();

      if (locked.status === target) {
        return { replay: true as const, locked };
      }
      if (
        locked.status !== PayoutRequestStatus.PROCESSING &&
        locked.status !== PayoutRequestStatus.PAID_UNRECONCILED
      ) {
        throw new MlmUserPayoutInvalidStatusException(
          'Only PROCESSING or PAID_UNRECONCILED payouts can be resolved',
        );
      }

      // F2: a gateway reference (or PAID_UNRECONCILED) is evidence that the
      // bank paid. FAILED would release the points as well: a double payment.
      // Hard refusal; if the payment really did not happen, an engineer fixes
      // the row by hand (runbook), it is not a one-click operator choice.
      if (
        input.outcome === 'FAILED' &&
        (locked.status === PayoutRequestStatus.PAID_UNRECONCILED ||
          Boolean(locked.gatewayRef))
      ) {
        throw new PayoutPaidCannotFailException();
      }

      // L1/RISK-F2: a PROCESSING row was claimed by process() and may be inside
      // the gateway call right now, or the call ended with an unknown outcome.
      // Checked under the same row lock process() claims with, so there is no
      // window between this check and the claim. FAILED returns the points
      // while the bank may still pay; it is never a one-click choice.
      if (
        input.outcome === 'FAILED' &&
        locked.status === PayoutRequestStatus.PROCESSING
      ) {
        throw new PayoutSentToBankCannotFailException();
      }

      const previousStatus = locked.status;
      const previousGatewayRef = locked.gatewayRef;
      locked.processedByUserId = actor.id;
      locked.processedAt = new Date();

      if (input.outcome === 'COMPLETED') {
        const ref = gatewayRefIn ?? locked.gatewayRef;
        if (!ref) {
          throw new PayoutGatewayRefRequiredException();
        }
        locked.status = PayoutRequestStatus.COMPLETED;
        locked.gatewayRef = ref;
        locked.rejectionReason = null;
        await em.getRepository(PayoutRequest).save(locked);
        await this.ledger.completeFrozen(
          {
            userId: locked.userId,
            amount: locked.amount,
            reason: WalletTxReason.WITHDRAW_COMPLETE,
            refType: 'payout_request',
            refId: locked.id,
            meta: { gatewayRef: ref, resolvedFrom: previousStatus },
          },
          em,
        );
      } else {
        locked.status = PayoutRequestStatus.PAY_FAILED;
        locked.rejectionReason = PAY_FAILED_PUBLIC_REASON;
        locked.gatewayRef = gatewayRefIn ?? locked.gatewayRef;
        await em.getRepository(PayoutRequest).save(locked);
        await this.ledger.releaseFrozen(
          {
            userId: locked.userId,
            amount: locked.amount,
            reason: WalletTxReason.WITHDRAW_RELEASE,
            refType: 'payout_request',
            refId: locked.id,
            meta: { payFailed: true, resolvedFrom: previousStatus },
          },
          em,
        );
      }
      return {
        replay: false as const,
        locked,
        previousStatus,
        previousGatewayRef,
      };
    });

    if (outcome.replay) {
      return {
        message: 'Payout was already resolved',
        data: this.toDto(outcome.locked),
      };
    }

    const { locked } = outcome;
    this.audit.info({
      action: 'admin.wallet.payout.resolve',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'payout_request',
      resourceId: locked.id,
      reason: note,
      meta: {
        userId: locked.userId,
        amount: locked.amount,
        resolution: input.outcome,
        previousStatus: outcome.previousStatus,
        previousGatewayRef: outcome.previousGatewayRef,
        gatewayRef: locked.gatewayRef,
        selfApproved,
      },
    });

    // The resolve is committed: a notification failure must not turn it into
    // a 500 (a retry would only replay). Record it and move on.
    try {
      if (input.outcome === 'COMPLETED') {
        await Promise.all([
          this.notify.toUser(
            locked.userId,
            'Withdrawal completed',
            `Your withdrawal of ${wholeText(locked.amount)} points (= ${wholeText(locked.fiatAmount ?? '—')} TWD) was paid out (ref ${locked.gatewayRef}).`,
            NotificationType.WALLET_WITHDRAW_COMPLETED,
            { payoutId: locked.id, userId: locked.userId },
          ),
          this.notify.toPayoutStaff(
            'Withdrawal resolved: completed',
            `Payout ${locked.id} resolved as COMPLETED by ${actor.email} (was ${outcome.previousStatus}).`,
            NotificationType.WALLET_WITHDRAW_STAFF_PROCESSED,
            { payoutId: locked.id, userId: locked.userId },
          ),
        ]);
      } else {
        await Promise.all([
          this.notify.toUser(
            locked.userId,
            'Withdrawal payment failed',
            `Bank transfer failed for ${wholeText(locked.amount)} points. Funds were returned to available balance.`,
            NotificationType.WALLET_WITHDRAW_PAY_FAILED,
            { payoutId: locked.id, userId: locked.userId },
          ),
          this.notify.toPayoutStaff(
            'Withdrawal resolved: failed',
            `Payout ${locked.id} resolved as FAILED by ${actor.email} (was ${outcome.previousStatus}); funds returned to the user.`,
            NotificationType.WALLET_WITHDRAW_STAFF_PAY_FAILED,
            { payoutId: locked.id, userId: locked.userId },
          ),
        ]);
      }
    } catch (err) {
      this.audit.error({
        action: 'admin.wallet.payout.resolve_notify',
        outcome: 'failure',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'payout_request',
        resourceId: locked.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    return { message: 'Payout resolved', data: this.toDto(locked) };
  }

  private async recordUnreconciled(
    actor: AuthUser,
    payoutId: string,
    gatewayRef: string,
    reason: string,
  ): Promise<ProcessResult> {
    // Log first: even if the DB write below fails, the money-out is on record.
    this.audit.error({
      action: 'admin.wallet.payout.unreconciled',
      outcome: 'failure',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'payout_request',
      resourceId: payoutId,
      reason,
      meta: { gatewayRef },
    });
    const outcome = await this.payouts.manager.transaction(async (em) => {
      const row = await this.lockPayout(em, payoutId);
      if (!row) throw new MlmUserPayoutNotFoundException();
      if (row.status !== PayoutRequestStatus.PROCESSING) {
        // An operator resolved this payout while the gateway call was in
        // flight (resolve()). Never overwrite that decision: the wallet was
        // already settled by it. Surface the conflict instead.
        return { conflict: true as const, row };
      }
      row.status = PayoutRequestStatus.PAID_UNRECONCILED;
      row.processedByUserId = actor.id;
      row.processedAt = new Date();
      row.gatewayRef = gatewayRef;
      // Owner-visible (getMine/listMine): no internal error text. The detail
      // stays in the audit row above and the staff notification.
      row.rejectionReason = UNRECONCILED_PUBLIC_REASON;
      return {
        conflict: false as const,
        row: await em.getRepository(PayoutRequest).save(row),
      };
    });
    if (outcome.conflict) {
      this.audit.error({
        action: 'admin.wallet.payout.paid_after_manual_resolve',
        outcome: 'failure',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'payout_request',
        resourceId: payoutId,
        reason,
        meta: { gatewayRef, currentStatus: outcome.row.status },
      });
      return {
        kind: 'paid_after_resolve' as const,
        locked: outcome.row,
        error: reason,
        gatewayRef,
      };
    }
    const locked = outcome.row;
    return { kind: 'unreconciled' as const, locked, error: reason };
  }

  /**
   * Notifications that never fail the request: by the time they run the
   * ledger move has committed, so a throw would turn a done payout into a 500.
   * A failure is audited (persisted) instead.
   */
  private guardedNotify(actor: AuthUser, payoutId: string) {
    const guard = async (fn: () => Promise<unknown>): Promise<void> => {
      try {
        await fn();
      } catch (err) {
        this.audit.error({
          action: 'admin.wallet.payout.process_notify',
          outcome: 'failure',
          actorId: actor.id,
          actorEmail: actor.email,
          resourceType: 'payout_request',
          resourceId: payoutId,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    };
    return {
      toUser: (...a: Parameters<WalletNotifyService['toUser']>) =>
        guard(() => this.notify.toUser(...a)),
      toPayoutStaff: (...a: Parameters<WalletNotifyService['toPayoutStaff']>) =>
        guard(() => this.notify.toPayoutStaff(...a)),
    };
  }

  private async finishProcess(actor: AuthUser, result: ProcessResult) {
    const notify = this.guardedNotify(actor, result.locked.id);
    if (result.kind === 'paid_after_resolve') {
      await notify.toPayoutStaff(
        'Withdrawal PAID after manual resolve',
        `Payout ${result.locked.id} was resolved manually (now ${result.locked.status}) while the gateway call was in flight, and the gateway then PAID it (ref ${result.gatewayRef}). The wallet was NOT changed again: check the bank and reconcile by hand.`,
        NotificationType.WALLET_WITHDRAW_STAFF_PAY_FAILED,
        { payoutId: result.locked.id, userId: result.locked.userId },
      );
      return {
        message:
          'Payout was paid by the gateway but had already been resolved manually; flagged for manual reconcile',
        data: this.toDto(result.locked),
      };
    }
    if (result.kind === 'unreconciled') {
      await notify.toPayoutStaff(
        'Withdrawal PAID but UNRECONCILED',
        `Payout ${result.locked.id}: gateway ref ${result.locked.gatewayRef} was paid out but the wallet settlement failed (${result.error}). Reconcile manually.`,
        NotificationType.WALLET_WITHDRAW_STAFF_PAY_FAILED,
        { payoutId: result.locked.id, userId: result.locked.userId },
      );
      return {
        message:
          'Payout was sent by the gateway but wallet settlement failed; flagged PAID_UNRECONCILED for manual reconcile',
        data: this.toDto(result.locked),
      };
    }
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
        notify.toUser(
          result.locked.userId,
          'Withdrawal payment failed',
          `Bank transfer failed for ${wholeText(result.locked.amount)} points. Funds were returned to available balance.`,
          NotificationType.WALLET_WITHDRAW_PAY_FAILED,
          { payoutId: result.locked.id, userId: result.locked.userId },
        ),
        notify.toPayoutStaff(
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
      notify.toUser(
        result.locked.userId,
        'Withdrawal completed',
        `Your withdrawal of ${wholeText(result.locked.amount)} points (= ${wholeText(result.locked.fiatAmount ?? '—')} TWD) was paid out (ref ${result.locked.gatewayRef}).`,
        NotificationType.WALLET_WITHDRAW_COMPLETED,
        { payoutId: result.locked.id, userId: result.locked.userId },
      ),
      notify.toPayoutStaff(
        'Withdrawal processed',
        `Payout ${result.locked.id} completed (ref ${result.locked.gatewayRef}).`,
        NotificationType.WALLET_WITHDRAW_STAFF_PROCESSED,
        { payoutId: result.locked.id, userId: result.locked.userId },
      ),
    ]);
    return { message: 'Payout processed', data: this.toDto(result.locked) };
  }

  private lockPayout(
    em: EntityManager,
    id: string,
  ): Promise<PayoutRequest | null> {
    return em
      .getRepository(PayoutRequest)
      .createQueryBuilder('p')
      .setLock('pessimistic_write')
      .where('p.id = :id', { id })
      .getOne();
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
