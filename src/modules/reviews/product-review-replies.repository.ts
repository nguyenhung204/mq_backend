import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductReviewReply } from './entities/product-review-reply.entity';

@Injectable()
export class ProductReviewRepliesRepository {
  constructor(
    @InjectRepository(ProductReviewReply)
    private readonly orm: Repository<ProductReviewReply>,
  ) {}

  async findByReviewId(reviewId: string): Promise<ProductReviewReply | null> {
    return this.orm.findOne({ where: { reviewId } });
  }

  async findByReviewIds(
    reviewIds: string[],
  ): Promise<Map<string, ProductReviewReply>> {
    const map = new Map<string, ProductReviewReply>();
    if (reviewIds.length === 0) return map;
    const rows = await this.orm.find({ where: { reviewId: In(reviewIds) } });
    for (const row of rows) {
      map.set(row.reviewId, row);
    }
    return map;
  }

  async upsert(
    reviewId: string,
    sellerId: string,
    body: string,
  ): Promise<ProductReviewReply> {
    const existing = await this.findByReviewId(reviewId);
    if (existing) {
      existing.body = body;
      existing.sellerId = sellerId;
      return this.orm.save(existing);
    }
    return this.orm.save(
      this.orm.create({ reviewId, sellerId, body }),
    );
  }

  async deleteByReviewId(reviewId: string): Promise<void> {
    await this.orm.delete({ reviewId });
  }

  async deleteBySellerId(sellerId: string): Promise<void> {
    await this.orm.delete({ sellerId });
  }
}
