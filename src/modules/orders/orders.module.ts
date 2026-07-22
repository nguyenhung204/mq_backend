import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ProductsModule } from '../products/products.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { CheckoutService } from './checkout.service';
import { OrderItem } from './entities/order-item.entity';
import { OrderStatusHistory } from './entities/order-status-history.entity';
import { Order } from './entities/order.entity';
import { RmaRequest } from './entities/rma-request.entity';
import { SellerSettlement } from './entities/seller-settlement.entity';
import { OrderExpiryJob } from './order-expiry.job';
import { OrderItemRepository } from './order-item.repository';
import { OrderPaymentService } from './order-payment.service';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStockService } from './order-stock.service';
import { OrderRepository } from './order.repository';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { ShippingQuoteService } from './shipping-quote.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Order,
      OrderItem,
      OrderStatusHistory,
      RmaRequest,
      SellerSettlement,
    ]),
    InventoryModule,
    ProductsModule,
    ShopsModule,
    UsersModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [OrdersController],
  providers: [
    OrderRepository,
    OrderItemRepository,
    OrderStatusHistoryRepository,
    ShippingQuoteService,
    OrderPaymentService,
    OrderStockService,
    CheckoutService,
    OrdersService,
    OrderExpiryJob,
  ],
  exports: [
    OrderRepository,
    OrderItemRepository,
    OrderStatusHistoryRepository,
    OrderStockService,
    OrdersService,
  ],
})
export class OrdersModule {}
