import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import {
  OrderProofFile,
  OrderProofKind,
} from '../entities/order-proof-file.entity';
import { PAYMENT_PROOF_RETENTION_YEARS } from '../../../common/constants/order.constants';
import { OrderStatus } from '../../../common/constants/order-status';
import { ACTIVE_RMA_STATUSES } from '../../../common/constants/rma-status';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { Order } from '../entities/order.entity';
import {
  proofNoticeCutoffAt,
  proofPurgeCutoffAt,
  proofRemindCutoffAt,
} from './proof-retention';

const DEFAULT_LIMIT = 200;

const PAYMENT_KINDS = [OrderProofKind.PAYMENT, OrderProofKind.PAYMENT_HISTORY];
const RMA_KINDS = [OrderProofKind.RMA_EVIDENCE, OrderProofKind.RMA_REFUND];
/**
 * Orders whose payment proofs run on the cancel/refund date (C1-5) instead of the
 * delivery date. Not listed (PENDING, PAID, CONFIRMED, PACKED, SHIPPED) = still in flight = never purged.
 */
export const CLOSED_ORDER_STATUSES = [
  OrderStatus.CANCELLED,
  OrderStatus.REFUNDED,
  OrderStatus.REFUND_APPROVED,
] as const;
/** Legacy upload-based (60-day) rule: RMA evidence and refund proofs only. */
const UPLOAD_BASED_WHERE = `f.kind IN (:...rmaKinds)`;
const UPLOAD_BASED_PARAMS = { rmaKinds: RMA_KINDS };

/**
 * Start of the payment-proof retention of an order (see paymentProofRetentionStart()):
 * delivery date for DELIVERED, otherwise the latest status-history row of the order's
 * CURRENT status (the cancel / refund moment), falling back to updated_at for legacy
 * orders without history.
 */
const RETENTION_START_SQL = `(
  CASE WHEN o.status = '${OrderStatus.DELIVERED}' THEN o.delivered_at
       ELSE COALESCE(
         (SELECT max(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = o.status),
         o.updated_at)
  END
)`;

/**
 * R7 + C1-5: first day (Asia/Taipei date) a payment proof may be deleted =
 * Taipei start date + 2 years + 1 day; a 29 Feb start rolls its anniversary to
 * 1 March (one extra day), matching proofDeletableFrom().
 * Postgres clamps 29 Feb + 2 years to 28 Feb, hence the CASE.
 */
const DELETE_DAY_SQL = `(
  (timezone('${SETTLEMENT_IANA_TZ}', ${RETENTION_START_SQL})::date + interval '${PAYMENT_PROOF_RETENTION_YEARS} years')::date
  + 1
  + CASE WHEN to_char(timezone('${SETTLEMENT_IANA_TZ}', ${RETENTION_START_SQL}), 'MM-DD') = '02-29' THEN 1 ELSE 0 END
)`;
const atTaipeiMidnight = (dateExpr: string) =>
  `((${dateExpr})::timestamp AT TIME ZONE '${SETTLEMENT_IANA_TZ}')`;

export type InsertProofFileInput = {
  kind: OrderProofKind;
  orderId: string;
  rmaId?: string | null;
  url: string;
  uploadedAt: Date;
};

@Injectable()
export class OrderProofFileRepository {
  constructor(
    @InjectRepository(OrderProofFile)
    private readonly orm: Repository<OrderProofFile>,
  ) {}

  async record(input: InsertProofFileInput): Promise<void> {
    if (!input.url) return;
    await this.orm
      .createQueryBuilder()
      .insert()
      .into(OrderProofFile)
      .values({
        kind: input.kind,
        orderId: input.orderId,
        rmaId: input.rmaId ?? null,
        url: input.url,
        uploadedAt: input.uploadedAt,
        notice30At: null,
        notice45At: null,
        purgedAt: null,
      })
      .orIgnore()
      .execute();
  }

  async recordMany(inputs: InsertProofFileInput[]): Promise<void> {
    for (const input of inputs) {
      await this.record(input);
    }
  }

  async reclassifyPaymentToHistory(url: string): Promise<void> {
    if (!url) return;
    await this.orm.update(
      { url, kind: OrderProofKind.PAYMENT, purgedAt: IsNull() },
      { kind: OrderProofKind.PAYMENT_HISTORY },
    );
  }

  async deleteByUrls(urls: string[]): Promise<void> {
    const unique = [...new Set(urls.filter(Boolean))];
    if (unique.length === 0) return;
    await this.orm.delete({ url: In(unique) });
  }

  async findDueForPurge(now = new Date(), limit = DEFAULT_LIMIT): Promise<OrderProofFile[]> {
    return this.orm
      .createQueryBuilder('f')
      .where('f.purged_at IS NULL')
      .andWhere(UPLOAD_BASED_WHERE, UPLOAD_BASED_PARAMS)
      .andWhere('f.uploaded_at <= :cutoff', { cutoff: proofPurgeCutoffAt(now) })
      .orderBy('f.uploaded_at', 'ASC')
      .take(limit)
      .getMany();
  }

  async findDueForRemind(now = new Date(), limit = DEFAULT_LIMIT): Promise<OrderProofFile[]> {
    return this.orm
      .createQueryBuilder('f')
      .where('f.purged_at IS NULL')
      .andWhere(UPLOAD_BASED_WHERE, UPLOAD_BASED_PARAMS)
      .andWhere('f.notice_45_at IS NULL')
      .andWhere('f.uploaded_at <= :remind', { remind: proofRemindCutoffAt(now) })
      .andWhere('f.uploaded_at > :purge', { purge: proofPurgeCutoffAt(now) })
      .orderBy('f.uploaded_at', 'ASC')
      .take(limit)
      .getMany();
  }

  async findDueForNotice(now = new Date(), limit = DEFAULT_LIMIT): Promise<OrderProofFile[]> {
    return this.orm
      .createQueryBuilder('f')
      .where('f.purged_at IS NULL')
      .andWhere(UPLOAD_BASED_WHERE, UPLOAD_BASED_PARAMS)
      .andWhere('f.notice_30_at IS NULL')
      .andWhere('f.uploaded_at <= :notice', { notice: proofNoticeCutoffAt(now) })
      .andWhere('f.uploaded_at > :remind', { remind: proofRemindCutoffAt(now) })
      .orderBy('f.uploaded_at', 'ASC')
      .take(limit)
      .getMany();
  }

  /** Payment proofs of completed / closed orders whose deletion day has arrived (R7, C1-5). */
  async findPaymentDueForPurge(now = new Date(), limit = DEFAULT_LIMIT): Promise<OrderProofFile[]> {
    return this.retainedPaymentFiles()
      .andWhere(`${atTaipeiMidnight(DELETE_DAY_SQL)} <= :now`, { now })
      .orderBy('f.uploadedAt', 'ASC')
      .take(limit)
      .getMany();
  }

  /**
   * C1-5: the ONE notice, 30 days before the deletion day: from that day on until the
   * deletion day, once per file. A stamp older than the window start was written under an
   * earlier schedule (the 1-year rule) and does not count.
   */
  async findPaymentDueForNotice(
    daysBefore: 30,
    now = new Date(),
    limit = DEFAULT_LIMIT,
  ): Promise<OrderProofFile[]> {
    const from = atTaipeiMidnight(`${DELETE_DAY_SQL} - ${daysBefore}`);
    const until = atTaipeiMidnight(DELETE_DAY_SQL);
    return this.retainedPaymentFiles()
      .andWhere(`(f.notice_before_30d_at IS NULL OR f.notice_before_30d_at < ${from})`)
      .andWhere(`${from} <= :now`, { now })
      .andWhere(`${until} > :now`, { now })
      .orderBy('f.uploadedAt', 'ASC')
      .take(limit)
      .getMany();
  }

  /** The cancel / refund moment of an order in a closed status (null when it has none). */
  async findClosedAt(orderId: string): Promise<Date | null> {
    const rows = (await this.orm.query(
      `SELECT max(h.created_at) AS at
         FROM order_status_history h JOIN orders o ON o.id = h.order_id
        WHERE o.id = $1 AND h.to_status = o.status`,
      [orderId],
    )) as Array<{ at: Date | null }>;
    return rows[0]?.at ? new Date(rows[0].at) : null;
  }

  async stampPaymentNotice(_daysBefore: 30, ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.orm.update({ id: In(ids) }, { noticeBefore30dAt: now });
  }

  private retainedPaymentFiles() {
    return this.orm
      .createQueryBuilder('f')
      .innerJoin(Order, 'o', 'o.id = f.order_id')
      .where('f.purged_at IS NULL')
      .andWhere('f.kind IN (:...kinds)', { kinds: PAYMENT_KINDS })
      .andWhere(
        `((o.status = :delivered AND o.delivered_at IS NOT NULL) OR o.status IN (:...closed))`,
        { delivered: OrderStatus.DELIVERED, closed: [...CLOSED_ORDER_STATUSES] },
      )
      // evidence of a running return / refund / dispute is never purged (nor noticed)
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM rma_requests ar WHERE ar.order_id = o.id AND ar.status IN (:...activeRma))`,
        { activeRma: [...ACTIVE_RMA_STATUSES] },
      );
  }

  async stampPurge(ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.orm.update({ id: In(ids) }, { purgedAt: now });
    await this.orm.update(
      { id: In(ids), notice30At: IsNull() },
      { notice30At: now },
    );
    await this.orm.update(
      { id: In(ids), notice45At: IsNull() },
      { notice45At: now },
    );
  }

  async stampNotice45(ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.orm.update({ id: In(ids) }, { notice45At: now });
    await this.orm.update(
      { id: In(ids), notice30At: IsNull() },
      { notice30At: now },
    );
  }

  async stampNotice30(ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.orm.update(
      { id: In(ids), notice30At: IsNull() },
      { notice30At: now },
    );
  }
}
