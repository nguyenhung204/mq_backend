import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProductsModule } from '../products/products.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { AdminOrdersController } from './admin-orders.controller';
import { AdminRmaController } from './admin-rma.controller';
import { AdminSettlementsController } from './admin-settlements.controller';
import { CheckoutService } from './checkout.service';
import { OrderItem } from './entities/order-item.entity';
import { OrderStatusHistory } from './entities/order-status-history.entity';
import { Order } from './entities/order.entity';
import { RmaRequest } from './entities/rma-request.entity';
import { SellerSettlement } from './entities/seller-settlement.entity';
import { OrderCancelService } from './order-cancel.service';
import { OrderExpiryJob } from './order-expiry.job';
import { OrderAccessService } from './order-access.service';
import { OrderItemRepository } from './order-item.repository';
import { OrderPaymentService } from './order-payment.service';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStatusService } from './order-status.service';
import { OrderStockService } from './order-stock.service';
import { OrderRepository } from './order.repository';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { RmaController } from './rma.controller';
import { RmaEvidenceImageService } from './rma-evidence-image.service';
import { RmaRepository } from './rma.repository';
import { RmaService } from './rma.service';
import { SellerSettlementRepository } from './seller-settlement.repository';
import { SellerSettlementService } from './seller-settlement.service';
import { SettlementsController } from './settlements.controller';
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
    NotificationsModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [
    OrdersController,
    AdminOrdersController,
    RmaController,
    AdminRmaController,
    SettlementsController,
    AdminSettlementsController,
  ],
  providers: [
    OrderRepository,
    OrderItemRepository,
    OrderStatusHistoryRepository,
    SellerSettlementRepository,
    SellerSettlementService,
    RmaRepository,
    OrderAccessService,
    ShippingQuoteService,
    OrderPaymentService,
    OrderStockService,
    CheckoutService,
    OrdersService,
    OrderStatusService,
    OrderCancelService,
    RmaEvidenceImageService,
    RmaService,
    OrderExpiryJob,
  ],
  exports: [
    OrderRepository,
    OrderItemRepository,
    OrderStatusHistoryRepository,
    OrderStockService,
    OrdersService,
    OrderStatusService,
    OrderCancelService,
    RmaService,
    SellerSettlementService,
  ],
})
export class OrdersModule {}
