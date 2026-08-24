import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import {
  OrderProofFile,
  OrderProofKind,
} from '../entities/order-proof-file.entity';
import {
  proofNoticeCutoffAt,
  proofPurgeCutoffAt,
  proofRemindCutoffAt,
} from './proof-retention';

const DEFAULT_LIMIT = 200;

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
      .andWhere('f.uploaded_at <= :cutoff', { cutoff: proofPurgeCutoffAt(now) })
      .orderBy('f.uploaded_at', 'ASC')
      .take(limit)
      .getMany();
  }

  async findDueForRemind(now = new Date(), limit = DEFAULT_LIMIT): Promise<OrderProofFile[]> {
    return this.orm
      .createQueryBuilder('f')
      .where('f.purged_at IS NULL')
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
      .andWhere('f.notice_30_at IS NULL')
      .andWhere('f.uploaded_at <= :notice', { notice: proofNoticeCutoffAt(now) })
      .andWhere('f.uploaded_at > :remind', { remind: proofRemindCutoffAt(now) })
      .orderBy('f.uploaded_at', 'ASC')
      .take(limit)
      .getMany();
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
