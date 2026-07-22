import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { ORDER_PENDING_EXPIRE_DAYS } from '../../common/constants/order.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { Order } from './entities/order.entity';
import { OrderItemRepository } from './order-item.repository';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStockService } from './order-stock.service';
import { OrderRepository } from './order.repository';

@Injectable()
export class OrderExpiryJob {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly stock: OrderStockService,
    @InjectPinoLogger(OrderExpiryJob.name)
    private readonly logger: PinoLogger,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async expirePendingOrders(): Promise<void> {
    const before = new Date();
    before.setUTCDate(before.getUTCDate() - ORDER_PENDING_EXPIRE_DAYS);

    const expired = await this.orderRepo.findExpiredPending(before, 100);
    if (expired.length === 0) return;

    this.logger.info(
      { count: expired.length, before },
      '[OrderExpiryJob] Cancelling expired PENDING orders',
    );

    for (const order of expired) {
      try {
        await this.dataSource.transaction(async (manager) => {
          const locked = await manager.findOne(Order, {
            where: { id: order.id },
            lock: { mode: 'pessimistic_write' },
          });
          if (!locked || locked.status !== OrderStatus.PENDING) return;

          const items = await this.itemRepo.findByOrderId(locked.id);
          await this.stock.release(
            items.map((i) => ({
              variantId: i.variantId,
              quantity: i.quantity,
            })),
            manager,
          );

          locked.status = OrderStatus.CANCELLED;
          locked.cancelReason = `Auto-cancelled: unpaid PENDING over ${ORDER_PENDING_EXPIRE_DAYS} days`;
          await this.orderRepo.save(locked, manager);

          await this.historyRepo.insert(
            {
              orderId: locked.id,
              fromStatus: OrderStatus.PENDING,
              toStatus: OrderStatus.CANCELLED,
              actorId: null,
              note: 'System auto-cancel expired PENDING',
            },
            manager,
          );
        });
      } catch (err) {
        this.logger.error(
          { err, orderId: order.id },
          '[OrderExpiryJob] Failed to expire order',
        );
      }
    }
  }
}
