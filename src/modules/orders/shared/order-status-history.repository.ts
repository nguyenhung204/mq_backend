import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import { OrderStatusHistory } from '../entities/order-status-history.entity';

@Injectable()
export class OrderStatusHistoryRepository {
  constructor(
    @InjectRepository(OrderStatusHistory)
    private readonly orm: Repository<OrderStatusHistory>,
  ) {}

  async insert(
    data: {
      orderId: string;
      fromStatus: OrderStatus | null;
      toStatus: OrderStatus;
      actorId: string | null;
      note?: string | null;
    },
    manager?: EntityManager,
  ): Promise<OrderStatusHistory> {
    const repo = manager
      ? manager.getRepository(OrderStatusHistory)
      : this.orm;
    const row = repo.create({
      orderId: data.orderId,
      fromStatus: data.fromStatus,
      toStatus: data.toStatus,
      actorId: data.actorId,
      note: data.note ?? null,
    });
    return repo.save(row);
  }

  async findByOrderId(orderId: string): Promise<OrderStatusHistory[]> {
    return this.orm.find({
      where: { orderId },
      order: { createdAt: 'ASC' },
    });
  }
}
