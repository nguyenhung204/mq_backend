import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { NotificationType } from '../../../common/constants/notification-type';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import {
  OrderProofFile,
  OrderProofKind,
} from '../entities/order-proof-file.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { PaymentProofImageService } from '../payment/payment-proof-image.service';
import { RmaEvidenceImageService } from '../rma/rma-evidence-image.service';
import { RmaRepository } from '../rma/rma.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderRepository } from '../shared/order.repository';
import { OrderProofFileRepository } from './order-proof-file.repository';
import { CLOSED_PROOF_STATUSES, isPaymentProofPurgeable } from './proof-retention';

/** Milestone 30 = 30 days left, 45 = 15 days left (name kept from the RMA upload-based notices). */
const DAYS_LEFT_BY_MILESTONE = { 30: '30', 45: '15' } as const;

@Injectable()
export class OrderProofRetentionJob {
  constructor(
    private readonly proofFiles: OrderProofFileRepository,
    private readonly orderRepo: OrderRepository,
    private readonly rmaRepo: RmaRepository,
    private readonly paymentImages: PaymentProofImageService,
    private readonly rmaImages: RmaEvidenceImageService,
    private readonly orderNotify: OrderNotifyService,
    private readonly dataSource: DataSource,
    @InjectPinoLogger(OrderProofRetentionJob.name)
    private readonly logger: PinoLogger,
  ) {}

  /**
   * Daily 03:00 GMT+8.
   * Payment proofs (R7, C1-5): purge from the day after the 2-year anniversary of the
   * order's completion (DELIVERED) or cancel/refund date; ONE notice 30 days before that day.
   * RMA evidence / refund proofs: reminders 30 and 15 days before, purge 2 years after upload.
   */
  @Cron('0 3 * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async runDailyRetention(): Promise<void> {
    const now = new Date();
    await this.purgeDue(now);
    await this.notifyMilestone(45, now);
    await this.notifyMilestone(30, now);
    await this.notifyPaymentNotice(30, now);
  }

  async purgeDue(now = new Date()): Promise<void> {
    const files = [
      ...(await this.proofFiles.findDueForPurge(now)),
      ...(await this.proofFiles.findPaymentDueForPurge(now)),
    ];
    if (files.length === 0) return;

    this.logger.info(
      { count: files.length },
      '[OrderProofRetentionJob] Purging expired proof files',
    );

    const purgedByOrder = new Map<string, OrderProofFile[]>();

    for (const group of this.groupByOrder(files)) {
      const purged = await this.purgeOrderFiles(group.orderId, group.files, now);
      if (purged.length > 0) {
        purgedByOrder.set(group.orderId, purged);
      }
    }

    for (const [orderId, purged] of purgedByOrder) {
      await this.notifyOrder(orderId, purged, 'purged');
    }
  }

  async notifyMilestone(milestone: 30 | 45, now = new Date()): Promise<void> {
    const files =
      milestone === 45
        ? await this.proofFiles.findDueForRemind(now)
        : await this.proofFiles.findDueForNotice(now);
    if (files.length === 0) return;

    this.logger.info(
      { count: files.length, milestone },
      '[OrderProofRetentionJob] Sending proof retention notices',
    );

    for (const group of this.groupByOrder(files)) {
      const ids = group.files.map((f) => f.id);
      if (milestone === 45) {
        await this.proofFiles.stampNotice45(ids, now);
      } else {
        await this.proofFiles.stampNotice30(ids, now);
      }
      await this.notifyOrder(group.orderId, group.files, milestone);
    }
  }

  /** C1-5: the one payment-proof notice, `daysBefore` (30) days before the deletion day. */
  async notifyPaymentNotice(daysBefore: 30, now = new Date()): Promise<void> {
    const files = await this.proofFiles.findPaymentDueForNotice(daysBefore, now);
    if (files.length === 0) return;

    this.logger.info(
      { count: files.length, daysBefore },
      '[OrderProofRetentionJob] Sending payment proof retention notices',
    );

    for (const group of this.groupByOrder(files)) {
      await this.proofFiles.stampPaymentNotice(
        daysBefore,
        group.files.map((f) => f.id),
        now,
      );
      await this.notifyOrder(group.orderId, group.files, 30);
    }
  }

  private groupByOrder(
    files: OrderProofFile[],
  ): Array<{ orderId: string; files: OrderProofFile[] }> {
    const map = new Map<string, OrderProofFile[]>();
    for (const file of files) {
      const list = map.get(file.orderId) ?? [];
      list.push(file);
      map.set(file.orderId, list);
    }
    return [...map.entries()].map(([orderId, groupFiles]) => ({
      orderId,
      files: groupFiles,
    }));
  }

  private async purgeOrderFiles(
    orderId: string,
    files: OrderProofFile[],
    now: Date,
  ): Promise<OrderProofFile[]> {
    const order = await this.orderRepo.findById(orderId);
    const rmaIds = [
      ...new Set(files.map((f) => f.rmaId).filter((id): id is string => Boolean(id))),
    ];
    const succeeded: OrderProofFile[] = [];
    // cancel / refund moment (status history) of a closed order, for the C1-5 retention start
    // same fallback as the SQL (RETENTION_START_SQL): orders without a history row use updated_at
    const closedAt =
      order && (CLOSED_PROOF_STATUSES as readonly string[]).includes(order.status)
        ? ((await this.proofFiles.findClosedAt(order.id)) ?? order.updatedAt ?? null)
        : null;
    // evidence of a running return / refund / dispute is never purged, whatever the date
    const openRma =
      order && files.some((f) => f.kind === OrderProofKind.PAYMENT || f.kind === OrderProofKind.PAYMENT_HISTORY)
        ? Boolean(await this.rmaRepo.findActiveByOrderId(order.id))
        : false;

    for (const file of files) {
      // R7 / C1-5: a payment proof is deleted only for a COMPLETED (DELIVERED) order, or a
      // CANCELLED / REFUNDED / REFUND_APPROVED one, and only from the day after the 2-year
      // anniversary of that date. The query already filters this; the check is repeated on
      // the order as read here so a status change in between (or a query/JS disagreement)
      // keeps the file.
      if (
        (file.kind === OrderProofKind.PAYMENT ||
          file.kind === OrderProofKind.PAYMENT_HISTORY) &&
        (openRma || !(order && isPaymentProofPurgeable({ ...order, closedAt }, now)))
      ) {
        this.logger.info(
          { fileId: file.id, orderId },
          '[OrderProofRetentionJob] Keeping payment proof: order not completed or retention year not over',
        );
        continue;
      }
      const deleted = await this.deleteStorage(file);
      if (!deleted) {
        this.logger.warn(
          { fileId: file.id, url: file.url },
          '[OrderProofRetentionJob] S3 delete failed; will retry',
        );
        continue;
      }
      succeeded.push(file);
    }

    if (succeeded.length === 0) return [];

    // M10: S3 calls above are slow; re-read the order under lock only now and
    // apply the purge to the fresh row so a concurrent status change or
    // re-upload is not overwritten by the entity read before the S3 calls.
    if (order) {
      await this.dataSource.transaction(async (manager) => {
        const locked = await manager.findOne(Order, {
          where: { id: orderId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked) return;
        for (const file of succeeded) this.applyOrderPurge(locked, file, now);
        await manager.save(Order, locked);
      });
    }
    // The RMAs are NOT read before the slow storage deletes: the purge is applied to the FRESH row under lock and
    // only the proof columns are written, never status (a full save of an old entity once reverted a confirmed refund).
    for (const rmaId of rmaIds) {
      const mine = succeeded.filter((f) => f.rmaId === rmaId);
      if (!mine.length) continue;
      await this.rmaRepo.mutateProofFields(rmaId, (fresh) => {
        const before = { ...fresh } as RmaRequest;
        for (const file of mine) this.applyRmaPurge(fresh, file, now);
        const patch: Record<string, unknown> = {};
        if (fresh.evidenceUrls !== before.evidenceUrls) patch.evidenceUrls = fresh.evidenceUrls;
        if (fresh.evidencePurgedCount !== before.evidencePurgedCount) patch.evidencePurgedCount = fresh.evidencePurgedCount;
        if (fresh.refundProofUrl !== before.refundProofUrl) patch.refundProofUrl = fresh.refundProofUrl;
        if (fresh.refundProofPurgedAt !== before.refundProofPurgedAt) patch.refundProofPurgedAt = fresh.refundProofPurgedAt;
        return patch;
      });
    }
    await this.proofFiles.stampPurge(
      succeeded.map((f) => f.id),
      now,
    );
    return succeeded;
  }

  private async deleteStorage(file: OrderProofFile): Promise<boolean> {
    if (
      file.kind === OrderProofKind.PAYMENT ||
      file.kind === OrderProofKind.PAYMENT_HISTORY
    ) {
      return this.paymentImages.tryDeleteByUrl(file.url);
    }
    return this.rmaImages.tryDeleteUrls([file.url]);
  }

  private applyOrderPurge(
    order: Order,
    file: OrderProofFile,
    now: Date,
  ): void {
    if (
      file.kind === OrderProofKind.PAYMENT &&
      order.paymentProofUrl === file.url
    ) {
      order.paymentProofUrl = null;
      order.paymentProofPurgedAt = now;
    }
    if (file.kind === OrderProofKind.PAYMENT_HISTORY) {
      order.paymentProofHistory = (order.paymentProofHistory ?? []).map(
        (entry) =>
          entry.url === file.url
            ? { ...entry, url: null, purgedAt: now.toISOString() }
            : entry,
      );
    }
  }

  private applyRmaPurge(
    rma: RmaRequest,
    file: OrderProofFile,
    now: Date,
  ): void {
    if (file.kind === OrderProofKind.RMA_EVIDENCE) {
      const before = rma.evidenceUrls?.length ?? 0;
      rma.evidenceUrls = (rma.evidenceUrls ?? []).filter((u) => u !== file.url);
      if ((rma.evidenceUrls?.length ?? 0) < before) {
        rma.evidencePurgedCount = (rma.evidencePurgedCount ?? 0) + 1;
      }
    }
    if (
      file.kind === OrderProofKind.RMA_REFUND &&
      rma.refundProofUrl === file.url
    ) {
      rma.refundProofUrl = null;
      rma.refundProofPurgedAt = now;
    }
  }

  private async notifyOrder(
    orderId: string,
    files: OrderProofFile[],
    milestone: 30 | 45 | 'purged',
  ): Promise<void> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) return;

    const rmaId = files.find((f) => f.rmaId)?.rmaId ?? undefined;
    const meta: Record<string, string> = {
      orderId: order.id,
      shopId: order.shopId,
    };
    if (rmaId) meta.rmaId = rmaId;

    if (milestone === 'purged') {
      await this.notifyParties(
        order,
        'Receipt files deleted',
        `Receipt files for order ${order.code} were deleted because the storage period ended.`,
        NotificationType.ORDER_PROOF_PURGED,
        meta,
      );
      return;
    }

    meta.milestone = String(milestone);
    meta.daysLeft = DAYS_LEFT_BY_MILESTONE[milestone];
    await this.notifyParties(
      order,
      'Receipt files will be deleted soon',
      `Receipt files for order ${order.code} will be deleted in ${meta.daysLeft} days. Please save a copy if you still need them.`,
      NotificationType.ORDER_PROOF_RETENTION_WARNING,
      meta,
    );
  }

  private async notifyParties(
    order: Order,
    title: string,
    body: string,
    type: NotificationType,
    meta: Record<string, string>,
  ): Promise<void> {
    await this.orderNotify.dispatch({
      type,
      meta,
      context: {
        shopId: order.shopId,
        buyerId: order.buyerId,
        title,
        body,
      },
    });
  }
}
