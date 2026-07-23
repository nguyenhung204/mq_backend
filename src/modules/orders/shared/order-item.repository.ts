import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { OrderItem } from '../entities/order-item.entity';

export interface InsertOrderItemData {
  orderId: string;
  variantId: string;
  productId: string;
  sku: string;
  titleSnapshot: string;
  imageSnapshot: string | null;
  unitPrice: string;
  quantity: number;
  lineTotal: string;
}

@Injectable()
export class OrderItemRepository {
  constructor(
    @InjectRepository(OrderItem)
    private readonly orm: Repository<OrderItem>,
  ) {}

  async insertMany(
    rows: InsertOrderItemData[],
    manager?: EntityManager,
  ): Promise<OrderItem[]> {
    if (rows.length === 0) return [];
    const repo = manager ? manager.getRepository(OrderItem) : this.orm;
    const entities = rows.map((r) => repo.create(r));
    return repo.save(entities);
  }

  async findByOrderId(orderId: string): Promise<OrderItem[]> {
    return this.orm.find({
      where: { orderId },
      order: { createdAt: 'ASC' },
    });
  }

  async findByOrderIds(orderIds: string[]): Promise<OrderItem[]> {
    if (orderIds.length === 0) return [];
    return this.orm.find({
      where: { orderId: In(orderIds) },
      order: { createdAt: 'ASC' },
    });
  }
}
