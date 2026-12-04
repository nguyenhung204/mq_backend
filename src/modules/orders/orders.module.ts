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
import { AdminRmaController } from './rma/admin-rma.controller';
import { AdminSettlementsController } from './settlements/admin-settlements.controller';
import { CheckoutService } from './checkout/checkout.service';
import { ManualOrderService } from './checkout/manual-order.service';
import { OrderFulfillmentComplaint } from './entities/order-fulfillment-complaint.entity';
import { OrderItem } from './entities/order-item.entity';
import { OrderStatusHistory } from './entities/order-status-history.entity';
import { Order } from './entities/order.entity';
import { OrderProofFile } from './entities/order-proof-file.entity';
import { RmaRequest } from './entities/rma-request.entity';
import { SellerSettlement } from './entities/seller-settlement.entity';
import { AdminWashTradingController } from './wash-trading/admin-wash-trading.controller';
import { WashTradingFlag } from './wash-trading/wash-trading-flag.entity';
import { WashTradingFlagService } from './wash-trading/wash-trading-flag.service';
import { OrderCancelService } from './cancel/order-cancel.service';
import { OrderRefundObligationsService } from './cancel/order-refund-obligations.service';
import { OrderRefundObligation } from './entities/order-refund-obligation.entity';
import { OrderExpiryJob } from './cancel/order-expiry.job';
import { StaleBillOrdersJob } from './cancel/stale-bill-orders.job';
import { SettingsModule } from '../settings/settings.module';
import { DividendModule } from '../dividend/dividend.module';
import { AdminOrderPaidAtController } from './paid-at/admin-order-paid-at.controller';
import { OrderPaidAtService } from './paid-at/order-paid-at.service';
import { OrderProofFileRepository } from './proof-retention/order-proof-file.repository';
import { OrderProofRetentionJob } from './proof-retention/order-proof-retention.job';
import { OrderFulfillmentComplaintsService } from './fulfillment/order-fulfillment-complaints.service';
import { OffPlatformPaymentService } from './payment/off-platform-payment.service';
import { PaymentProofImageService } from './payment/payment-proof-image.service';
import { OrderAccessService } from './shared/order-access.service';
import { OrderItemRepository } from './shared/order-item.repository';
import { OrderNotifyService } from './shared/order-notify.service';
import { OrderPaymentService } from './shared/order-payment.service';
import { OrderStatusHistoryRepository } from './shared/order-status-history.repository';
import { OrderStatusService } from './status/order-status.service';
import { OrderStockService } from './shared/order-stock.service';
import { OrderSalesEligibilityService } from './shared/order-sales-eligibility.service';
import { OrderSalesEligibilityJob } from './shared/order-sales-eligibility.job';
import { OrderRepository } from './shared/order.repository';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { RmaController } from './rma/rma.controller';
import { RmaEvidenceImageService } from './rma/rma-evidence-image.service';
import { RmaRepository } from './rma/rma.repository';
import { RmaService } from './rma/rma.service';
import { RmaSlaJob } from './rma/rma-sla.job';
import { SellerSettlementRepository } from './settlements/seller-settlement.repository';
import { SellerSettlementService } from './settlements/seller-settlement.service';
import { SettlementsController } from './settlements/settlements.controller';
import { ShippingQuoteService } from './checkout/shipping-quote.service';
import { RegionsModule } from '../regions/regions.module';
import { FxModule } from '../fx/fx.module';
import { RefundCase } from './refund-cases/entities/refund-case.entity';
import { RefundCaseEvent } from './refund-cases/entities/refund-case-event.entity';
import { AdminRefundCasesController } from './refund-cases/admin-refund-cases.controller';
import { RefundCaseRecorder } from './refund-cases/refund-case.recorder';
import { RefundCasesController } from './refund-cases/refund-cases.controller';
import { RefundCasesService } from './refund-cases/refund-cases.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Order,
      OrderProofFile,
      OrderFulfillmentComplaint,
      OrderItem,
      OrderStatusHistory,
      RmaRequest,
      SellerSettlement,
      OrderRefundObligation,
      RefundCase,
      RefundCaseEvent,
      WashTradingFlag,
    ]),
    InventoryModule,
    SettingsModule,
    DividendModule,
    ProductsModule,
    ShopsModule,
    UsersModule,
    NotificationsModule,
    RbacModule,
    LoggingModule,
    FxModule,
    RegionsModule,
  ],
  controllers: [
    OrdersController,
    AdminOrdersController,
    RmaController,
    AdminRmaController,
    SettlementsController,
    AdminSettlementsController,
    AdminWashTradingController,
    AdminOrderPaidAtController,
    RefundCasesController,
    AdminRefundCasesController,
  ],
  providers: [
    OrderRepository,
    OrderItemRepository,
    OrderStatusHistoryRepository,
    SellerSettlementRepository,
    SellerSettlementService,
    RmaRepository,
    OrderAccessService,
    OrderNotifyService,
    ShippingQuoteService,
    OrderPaymentService,
    OrderStockService,
    OrderSalesEligibilityService,
    OrderSalesEligibilityJob,
    CheckoutService,
    ManualOrderService,
    OrdersService,
    OrderStatusService,
    OrderCancelService,
    OrderRefundObligationsService,
    WashTradingFlagService,
    RmaEvidenceImageService,
    RmaService,
    RmaSlaJob,
    PaymentProofImageService,
    OffPlatformPaymentService,
    OrderFulfillmentComplaintsService,
    OrderExpiryJob,
    StaleBillOrdersJob,
    OrderProofFileRepository,
    OrderProofRetentionJob,
    OrderPaidAtService,
    RefundCaseRecorder,
    RefundCasesService,
  ],
  exports: [
    OrderRepository,
    OrderItemRepository,
    OrderStatusHistoryRepository,
    OrderStockService,
    OrderSalesEligibilityService,
    OrdersService,
    OrderStatusService,
    OrderCancelService,
    OrderFulfillmentComplaintsService,
    RmaService,
    SellerSettlementService,
    SellerSettlementRepository,
  ],
})
export class OrdersModule {}
