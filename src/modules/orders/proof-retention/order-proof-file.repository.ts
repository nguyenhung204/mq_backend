import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import {
  OrderProofFile,
  OrderProofKind,
} from '../entities/order-proof-file.entity';
import { OrderStatus } from '../../../common/constants/order-status';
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
 * Orders that will never complete normally (or no longer count as completed): their payment
 * proofs follow the upload-based 30/45/60-day rule, not the 1-year-from-completion rule.
 * Not listed (PENDING, PAID, CONFIRMED, PACKED, SHIPPED) = still in flight = never purged;
 * DELIVERED has its own R7 queries.
 */
export const CLOSED_ORDER_STATUSES = [
  OrderStatus.CANCELLED,
  OrderStatus.REFUNDED,
  OrderStatus.REFUND_APPROVED,
] as const;
/** Upload-based (60-day) rule applies to: RMA files, and payment files of closed orders. */
const UPLOAD_BASED_WHERE = `(
  f.kind IN (:...rmaKinds)
  OR (f.kind IN (:...payKinds) AND f.order_id IN (SELECT co.id FROM orders co WHERE co.status IN (:...closedStatuses)))
)`;
const UPLOAD_BASED_PARAMS = {
  rmaKinds: RMA_KINDS,
  payKinds: PAYMENT_KINDS,
  closedStatuses: [...CLOSED_ORDER_STATUSES],
};

/**
 * R7: first day (Asia/Taipei date) a payment proof may be deleted =
 * Taipei completion date + 1 year + 1 day; a 29 Feb completion rolls its
 * anniversary to 1 March (one extra day), matching proofDeletableFrom().
 * Postgres clamps 29 Feb + 1 year to 28 Feb, hence the CASE.
 */
const DELETE_DAY_SQL = `(
  (timezone('${SETTLEMENT_IANA_TZ}', o.delivered_at)::date + interval '1 year')::date
  + 1
  + CASE WHEN to_char(timezone('${SETTLEMENT_IANA_TZ}', o.delivered_at), 'MM-DD') = '02-29' THEN 1 ELSE 0 END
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

  /** Payment proofs of DELIVERED orders whose deletion day has arrived (R7). */
  async findPaymentDueForPurge(now = new Date(), limit = DEFAULT_LIMIT): Promise<OrderProofFile[]> {
    return this.completedPaymentFiles()
      .andWhere(`${atTaipeiMidnight(DELETE_DAY_SQL)} <= :now`, { now })
      .orderBy('f.uploadedAt', 'ASC')
      .take(limit)
      .getMany();
  }

  /**
   * Payment proofs due for the notice `daysBefore` the deletion day (30 or 15):
   * from that day on, until the next stage begins, once per file.
   */
  async findPaymentDueForNotice(
    daysBefore: 30 | 15,
    now = new Date(),
    limit = DEFAULT_LIMIT,
  ): Promise<OrderProofFile[]> {
    const stamp = daysBefore === 30 ? 'f.notice_before_30d_at' : 'f.notice_before_15d_at';
    const nextStageDays = daysBefore === 30 ? 15 : 0;
    const from = atTaipeiMidnight(`${DELETE_DAY_SQL} - ${daysBefore}`);
    const until = atTaipeiMidnight(`${DELETE_DAY_SQL} - ${nextStageDays}`);
    return this.completedPaymentFiles()
      .andWhere(`${stamp} IS NULL`)
      .andWhere(`${from} <= :now`, { now })
      .andWhere(`${until} > :now`, { now })
      .orderBy('f.uploadedAt', 'ASC')
      .take(limit)
      .getMany();
  }

  async stampPaymentNotice(daysBefore: 30 | 15, ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    if (daysBefore === 15) {
      await this.orm.update({ id: In(ids) }, { noticeBefore15dAt: now });
      // a file first seen inside the 15-day window never gets the 30-day notice afterwards
      await this.orm.update(
        { id: In(ids), noticeBefore30dAt: IsNull() },
        { noticeBefore30dAt: now },
      );
      return;
    }
    await this.orm.update(
      { id: In(ids), noticeBefore30dAt: IsNull() },
      { noticeBefore30dAt: now },
    );
  }

  private completedPaymentFiles() {
    return this.orm
      .createQueryBuilder('f')
      .innerJoin(Order, 'o', 'o.id = f.order_id')
      .where('f.purged_at IS NULL')
      .andWhere('f.kind IN (:...kinds)', { kinds: PAYMENT_KINDS })
      .andWhere('o.status = :delivered', { delivered: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at IS NOT NULL');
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
