import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientIpThrottlerGuard } from './common/guards/client-ip-throttler.guard';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggerModule } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import configuration from './config/configuration';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { HealthController } from './health.controller';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { MaintenanceWritesInterceptor } from './common/interceptors/maintenance-writes.interceptor';
import { RequestContextInterceptor } from './common/interceptors/request-context.interceptor';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { MailModule } from './infra/mail/mail.module';
import { RedisModule } from './infra/redis/redis.module';
import { StorageModule } from './infra/storage/storage.module';
import { LoggingModule } from './infra/logging/logging.module';
import { buildPinoParams } from './infra/logging/pino-logger.config';
import { RbacModule } from './common/rbac/rbac.module';
import { AuthModule } from './modules/auth/auth.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ShopsModule } from './modules/shops/shops.module';
import { ProductsModule } from './modules/products/products.module';
import { UsersModule } from './modules/users/users.module';
import { AuditModule } from './modules/audit/audit.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { OrdersModule } from './modules/orders/orders.module';
import { User } from './modules/users/entities/user.entity';
import { DsarRequest } from './modules/users/entities/dsar-request.entity';
import { Notification } from './modules/notifications/entities/notification.entity';
import { NotificationTarget } from './modules/notifications/entities/notification-target.entity';
import { NotificationUser } from './modules/notifications/entities/notification-user.entity';
import { Shop } from './modules/shops/entities/shop.entity';
import { Product } from './modules/products/entities/product.entity';
import { Category } from './modules/products/entities/category.entity';
import { Warehouse } from './modules/inventory/entities/warehouse.entity';
import { WarehouseInventory } from './modules/inventory/entities/warehouse-inventory.entity';
import { Variant } from './modules/inventory/entities/variant.entity';
import { InventorySlipItem } from './modules/inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from './modules/inventory/entities/inventory-slip.entity';
import { InventoryTransfer } from './modules/inventory/entities/inventory-transfer.entity';
import { InventoryTransferItem } from './modules/inventory/entities/inventory-transfer-item.entity';
import { StockLedger } from './modules/inventory/entities/stock-ledger.entity';
import { Order } from './modules/orders/entities/order.entity';
import { OrderProofFile } from './modules/orders/entities/order-proof-file.entity';
import { OrderRefundObligation } from './modules/orders/entities/order-refund-obligation.entity';
import { regionsAfterSync, regionsBeforeSync } from './database/region-sync-guard';
import { subAccountsAfterSync } from './database/sub-accounts-sync-guard';
import { RegionsModule } from './modules/regions/regions.module';
import { SubAccountInvite } from './modules/sub-accounts/entities/sub-account-invite.entity';
import { SubAccountsModule } from './modules/sub-accounts/sub-accounts.module';
import { Region } from './modules/regions/entities/region.entity';
import { RefundCase } from './modules/orders/refund-cases/entities/refund-case.entity';
import { RefundCaseEvent } from './modules/orders/refund-cases/entities/refund-case-event.entity';
import { SystemSettingHistory } from './modules/settings/entities/system-setting-history.entity';
import { SystemSetting } from './modules/settings/entities/system-setting.entity';
import { SettingsModule } from './modules/settings/settings.module';
import { AccountingExportModule } from './modules/accounting-export/accounting-export.module';
import { DividendModule } from './modules/dividend/dividend.module';
import { DividendRate } from './modules/dividend/entities/dividend-rate.entity';
import { DividendSlotEntry } from './modules/dividend/entities/dividend-slot-entry.entity';
import { DividendSettlement } from './modules/dividend/entities/dividend-settlement.entity';
import { DividendSettlementItem } from './modules/dividend/entities/dividend-settlement-item.entity';
import { DividendSettlementModule } from './modules/dividend/dividend-settlement.module';
import { dividendSettlementsAfterSync } from './database/dividend-settlement-sync-guard';
import { WashTradingFlag } from './modules/orders/wash-trading/wash-trading-flag.entity';
import { OrderItem } from './modules/orders/entities/order-item.entity';
import { CommissionBaseOrder } from './modules/commission/entities/commission-base-order.entity';
import { OrderPaidAtHistory } from './modules/orders/entities/order-paid-at-history.entity';
import { OrderFulfillmentComplaint } from './modules/orders/entities/order-fulfillment-complaint.entity';
import { OrderStatusHistory } from './modules/orders/entities/order-status-history.entity';
import { RmaRequest } from './modules/orders/entities/rma-request.entity';
import { SellerSettlement } from './modules/orders/entities/seller-settlement.entity';
import { AuditLog } from './infra/logging/audit-log.entity';
import { BackupsModule } from './modules/backups/backups.module';
import { Backup } from './modules/backups/entities/backup.entity';
import { MarketingModule } from './modules/marketing/marketing.module';
import { Promotion } from './modules/marketing/entities/promotion.entity';
import { Banner } from './modules/marketing/entities/banner.entity';
import { MarketingFolder } from './modules/marketing/entities/marketing-folder.entity';
import { MarketingAsset } from './modules/marketing/entities/marketing-asset.entity';
import { FinanceModule } from './modules/finance/finance.module';
import { FinanceConfig } from './modules/finance/entities/finance-config.entity';
import { SellerPayout } from './modules/finance/entities/seller-payout.entity';
import { PlatformFeePeriodMark } from './modules/finance/entities/platform-fee-period-mark.entity';
import { SellerPayoutItem } from './modules/finance/entities/seller-payout-item.entity';
import { WalletModule } from './modules/wallet/wallet.module';
import { Wallet } from './modules/wallet/entities/wallet.entity';
import { WalletTransaction } from './modules/wallet/entities/wallet-transaction.entity';
import { PayoutRequest } from './modules/wallet/entities/payout-request.entity';
import { MlmModule } from './modules/mlm/mlm.module';
import { MlmClosure } from './modules/mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from './modules/mlm/entities/mlm-rank-config.entity';
import { MlmRankPromotionRule } from './modules/mlm/entities/mlm-rank-promotion-rule.entity';
import { CommissionModule } from './modules/commission/commission.module';
import { CommissionLedger } from './modules/commission/entities/commission-ledger.entity';
import { CommissionPeriodMark } from './modules/commission/entities/commission-period-mark.entity';
import { MonthlyVolumeSnapshot } from './modules/commission/entities/monthly-volume-snapshot.entity';
import { QuarterlyFxLock } from './modules/commission/entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from './modules/commission/entities/quarterly-rank-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from './modules/commission/entities/settlement-batch.entity';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { AdminDashboardModule } from './modules/admin-dashboard/admin-dashboard.module';
import { SellerDashboardModule } from './modules/seller-dashboard/seller-dashboard.module';
import { ProductReview } from './modules/reviews/entities/product-review.entity';
import { ProductReviewReply } from './modules/reviews/entities/product-review-reply.entity';
import { RbacAdminModule } from './modules/rbac-admin/rbac-admin.module';
import { RbacPermissionOverride } from './modules/rbac-admin/entities/rbac-permission-override.entity';
import { FxRate } from './modules/fx/entities/fx-rate.entity';
import { FxModule } from './modules/fx/fx.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => buildPinoParams(config),
    }),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: { url: config.getOrThrow<string>('redisUrl') },
      }),
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        url: config.getOrThrow<string>('databaseUrl'),
        entities: [
          User,
          DsarRequest,
          Notification,
          NotificationTarget,
          NotificationUser,
          Shop,
          Product,
          Category,
          Warehouse,
          WarehouseInventory,
          Variant,
          InventorySlip,
          InventorySlipItem,
          InventoryTransfer,
          InventoryTransferItem,
          StockLedger,
          Order,
          OrderProofFile,
          OrderRefundObligation,
          RefundCase,
          Region,
          RefundCaseEvent,
          WashTradingFlag,
          SubAccountInvite,
          SystemSetting,
          SystemSettingHistory,
          DividendRate,
          DividendSlotEntry,
          DividendSettlement,
          DividendSettlementItem,
          OrderItem,
          OrderFulfillmentComplaint,
          OrderStatusHistory,
          OrderPaidAtHistory,
          CommissionBaseOrder,
          RmaRequest,
          SellerSettlement,
          AuditLog,
          Backup,
          Promotion,
          Banner,
          MarketingFolder,
          MarketingAsset,
          FinanceConfig,
          SellerPayout,
          SellerPayoutItem,
          PlatformFeePeriodMark,
          Wallet,
          WalletTransaction,
          PayoutRequest,
          MlmClosure,
          MlmRankConfig,
          MlmRankPromotionRule,
          CommissionLedger,
          CommissionPeriodMark,
          MonthlyVolumeSnapshot,
          SettlementBatch,
          GlobalFundSettlement,
          QuarterlyRankSnapshot,
          QuarterlyFxLock,
          ProductReview,
          ProductReviewReply,
          RbacPermissionOverride,
          FxRate,
        ],
        // Dev empty DBs: TypeORM default runs migrations *before* synchronize,
        // which breaks incremental ALTERs. We reorder in dataSourceFactory.
        synchronize: false,
        migrationsRun: false,
        migrations: [__dirname + '/database/migrations/*{.ts,.js}'],
        logging: ['error', 'warn'],
      }),
      // WARNING: pending migrations run on EVERY boot (below), so a failing
      // migration blocks startup. TYPEORM_SYNC=true additionally runs
      // synchronize() first and can alter/drop schema to match entities —
      // never enable it in production. Test migrations on a DB copy first.
      dataSourceFactory: async (options) => {
        const shouldSync = process.env.TYPEORM_SYNC === 'true';
        const dataSource = new DataSource({
          ...options!,
          synchronize: false,
          migrationsRun: false,
        });
        await dataSource.initialize();
        if (shouldSync) {
          await regionsBeforeSync(dataSource); // C3a: backfill before the sync can fail on existing orders
          await dataSource.synchronize();
          await regionsAfterSync(dataSource); // C3a: the sync drops the region FKs: put them back
          await subAccountsAfterSync(dataSource); // C4: the sync drops the self FKs of users: put them back
          await dividendSettlementsAfterSync(dataSource); // C5: the sync drops the CHECKs, the partial index and the guard triggers
        }
        await dataSource.runMigrations({ transaction: 'each' });
        return dataSource;
      },
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 100,
      },
    ]),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    LoggingModule,
    RedisModule,
    MailModule,
    StorageModule,
    RbacModule,
    UsersModule,
    AuthModule,
    NotificationsModule,
    ShopsModule,
    ProductsModule,
    AuditModule,
    InventoryModule,
    OrdersModule,
    BackupsModule,
    MarketingModule,
    FinanceModule,
    WalletModule,
    MlmModule,
    CommissionModule,
    ReviewsModule,
    AdminDashboardModule,
    SellerDashboardModule,
    RbacAdminModule,
    FxModule,
    SettingsModule,
    AccountingExportModule,
    DividendModule,
    DividendSettlementModule,
    RegionsModule,
    SubAccountsModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestContextInterceptor,
    },
    {
      // Outer: cache final envelope after ResponseInterceptor on @Idempotent routes.
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: MaintenanceWritesInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseInterceptor,
    },
    {
      provide: APP_GUARD,
      useClass: ClientIpThrottlerGuard,
    },
  ],
})
export class AppModule {}
