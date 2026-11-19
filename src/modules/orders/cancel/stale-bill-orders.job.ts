import { StaleBillClockFields, staleBillSince } from '../shared/stale-bill-clock';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { NotificationType } from '../../../common/constants/notification-type';
import { ORDER_BILL_SELLER_REVIEW_HOURS } from '../../../common/constants/order.constants';
import { taipeiDateString } from '../../../common/taipei-date';
import { MailService } from '../../../infra/mail/mail.service';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { ShopsRepository } from '../../shops/shops.repository';
import { UsersService } from '../../users/users.service';
import { OffPlatformPaymentService } from '../payment/off-platform-payment.service';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderRepository } from '../shared/order.repository';
import { SettingsService } from '../../settings/settings.service';
import { OrderCancelService } from './order-cancel.service';

const MS_DAY = 24 * 3600_000;
const PAGE = 100;
/** Hard stop per run per stage so a bad row can never keep the job looping. */
const MAX_PAGES = 50;
/**
 * R5: PENDING orders whose bill (payment proof) the seller has not handled.
 * Daily, Asia/Taipei:
 *  1. when setting `proofStaleAutoCancelDays` is set (not null): cancel orders whose
 *     first proof is at least that many days old (elapsed 24 h days), through the
 *     existing cancel path (lock, re-check, release stock once, audit, notify both);
 *  2. for the remaining ones whose bill has waited a full day: mark "needs handling"
 *     (the existing payment escalation flag, set after 48 h) and send the seller one
 *     in-app reminder per day (claimed atomically per order and day) and, C1-7, the
 *     same reminder by EMAIL (shop owner, one per order per day: it rides on the same
 *     claim; no address = no email; a mail failure is logged and never blocks the job
 *     or hands the claim back; the mail carries only the order code and a link).
 * Single threshold reading: follow-up D5 (a separate warning threshold) is unanswered,
 * so there is only the auto-cancel threshold; the daily reminder runs regardless.
 */
@Injectable()
export class StaleBillOrdersJob {
  constructor(
    private readonly orderRepo: OrderRepository,
    private readonly cancelService: OrderCancelService,
    private readonly offPlatformPayment: OffPlatformPaymentService,
    private readonly orderNotify: OrderNotifyService,
    private readonly settings: SettingsService,
    private readonly shopsRepo: ShopsRepository,
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    @InjectPinoLogger(StaleBillOrdersJob.name)
    private readonly logger: PinoLogger,
  ) {}

  /** 09:00 Asia/Taipei every day. */
  @Cron('0 9 * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async runDaily(): Promise<void> {
    await this.run(new Date());
  }

  async run(now: Date): Promise<{ cancelled: number; reminded: number; escalated: number }> {
    const cancelled = await this.autoCancel(now);
    const { reminded, escalated } = await this.remind(now);
    this.logger.info(
      { cancelled, reminded, escalated },
      '[StaleBillOrdersJob] Finished daily stale-bill pass',
    );
    return { cancelled, reminded, escalated };
  }

  private async autoCancel(now: Date): Promise<number> {
    const days = await this.settings.get<number | null>('proofStaleAutoCancelDays');
    if (days == null) return 0;
    const before = new Date(now.getTime() - days * MS_DAY);
    let cancelled = 0;
    let afterId: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const rows = await this.orderRepo.findStaleBillCandidates({
        firstProofBefore: before,
        afterId,
        limit: PAGE,
      });
      if (rows.length === 0) break;
      for (const order of rows) {
        try {
          if (await this.cancelService.cancelStaleBill(order.id, before, days)) cancelled += 1;
        } catch (err) {
          this.logger.error({ err, orderId: order.id }, '[StaleBillOrdersJob] auto-cancel failed');
        }
      }
      afterId = rows[rows.length - 1].id;
      if (rows.length < PAGE) break;
    }
    return cancelled;
  }

  private async remind(now: Date): Promise<{ reminded: number; escalated: number }> {
    const today = taipeiDateString(now);
    const autoDays = await this.settings.get<number | null>('proofStaleAutoCancelDays');
    const before = new Date(now.getTime() - MS_DAY);
    const escalateBefore = new Date(now.getTime() - ORDER_BILL_SELLER_REVIEW_HOURS * 3600_000);
    let reminded = 0;
    let escalated = 0;
    let afterId: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const rows = await this.orderRepo.findStaleBillCandidates({
        firstProofBefore: before,
        afterId,
        limit: PAGE,
      });
      if (rows.length === 0) break;
      for (const order of rows) {
        try {
          // "needs handling" marker = the existing escalation flag (idempotent, locked re-check inside)
          if (
            !order.paymentEscalatedAt &&
            staleBillSince(order) &&
            staleBillSince(order)!.getTime() <= escalateBefore.getTime()
          ) {
            const result = await this.offPlatformPayment.escalateStaleProof(order);
            if (result.paymentEscalatedAt && !order.paymentEscalatedAt) escalated += 1;
          }
          if (await this.orderRepo.claimStaleBillReminder(order.id, today)) {
            try {
              await this.sendReminder(order, now, autoDays);
            } catch (err) {
              // keep the per-day claim only if the reminder went out: hand it back so the next run retries
              await this.orderRepo.releaseStaleBillReminder(
                order.id,
                today,
                order.staleBillRemindedOn ?? null,
              );
              throw err;
            }
            reminded += 1;
          }
        } catch (err) {
          this.logger.error({ err, orderId: order.id }, '[StaleBillOrdersJob] reminder failed');
        }
      }
      afterId = rows[rows.length - 1].id;
      if (rows.length < PAGE) break;
    }
    return { reminded, escalated };
  }

  private async sendReminder(
    order: { id: string; code: string; shopId: string } & StaleBillClockFields,
    now: Date,
    autoDays: number | null,
  ): Promise<void> {
    const since = staleBillSince(order);
    const waited = since ? Math.max(1, Math.floor((now.getTime() - since.getTime()) / MS_DAY)) : 1;
    const tail =
      autoDays != null
        ? ` The order is cancelled automatically ${autoDays} days after the bill was submitted (the latest upload after a rejection) if it is still unhandled.`
        : '';
    await this.orderNotify.toShopOwner(
      order.shopId,
      'Payment proof waiting for you',
      `Order ${order.code}: the payment proof has been waiting ${waited} day(s). Please confirm or reject it.${tail}`,
      NotificationType.ORDER_STALE_BILL_REMINDER,
      { orderId: order.id, shopId: order.shopId, orderCode: order.code },
    );
    await this.emailReminder(order);
  }

  /** C1-7: best effort, never throws. */
  private async emailReminder(order: { id: string; code: string; shopId: string }): Promise<void> {
    try {
      const shop = await this.shopsRepo.findById(order.shopId);
      if (!shop?.ownerId) return;
      const owner = await this.usersService.findById(shop.ownerId);
      if (!owner?.email) return;
      const base = (this.config.get<string>('frontendUrl') ?? '').replace(/\/+$/, '');
      await this.mail.send({
        template: 'ORDER_STALE_BILL_REMINDER',
        to: owner.email,
        variables: { orderCode: order.code, link: `${base}/seller/orders` },
      });
    } catch (err) {
      this.logger.warn(
        { orderId: order.id, err: err instanceof Error ? err.message : String(err) },
        '[StaleBillOrdersJob] reminder email failed (in-app reminder was sent)',
      );
    }
  }
}
