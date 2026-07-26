import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggerModule } from 'nestjs-pino';
import configuration from './config/configuration';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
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
import { Shop } from './modules/shops/entities/shop.entity';
import { Product } from './modules/products/entities/product.entity';
import { Category } from './modules/products/entities/category.entity';
import { Warehouse } from './modules/inventory/entities/warehouse.entity';
import { Variant } from './modules/inventory/entities/variant.entity';
import { InventorySlipItem } from './modules/inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from './modules/inventory/entities/inventory-slip.entity';
import { StockLedger } from './modules/inventory/entities/stock-ledger.entity';
import { Order } from './modules/orders/entities/order.entity';
import { OrderItem } from './modules/orders/entities/order-item.entity';
import { OrderStatusHistory } from './modules/orders/entities/order-status-history.entity';
import { RmaRequest } from './modules/orders/entities/rma-request.entity';
import { SellerSettlement } from './modules/orders/entities/seller-settlement.entity';
import { AuditLog } from './infra/logging/audit-log.entity';
import { BackupsModule } from './modules/backups/backups.module';
import { Backup } from './modules/backups/entities/backup.entity';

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
          Shop,
          Product,
          Category,
          Warehouse,
          Variant,
          InventorySlip,
          InventorySlipItem,
          StockLedger,
          Order,
          OrderItem,
          OrderStatusHistory,
          RmaRequest,
          SellerSettlement,
          AuditLog,
          Backup,
        ],
        synchronize: config.get<boolean>('typeormSync') ?? false,
        logging: ['error', 'warn'],
      }),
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
  ],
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
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
