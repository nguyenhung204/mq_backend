import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { RedisModule } from '../../infra/redis/redis.module';
import { StorageModule } from '../../infra/storage/storage.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProductsModule } from '../products/products.module';
import { ShopsModule } from '../shops/shops.module';
import { Banner } from './entities/banner.entity';
import { Promotion } from './entities/promotion.entity';
import { AdminBannersController } from './banners/admin-banners.controller';
import { BannersController } from './banners/banners.controller';
import { BannersRepository } from './banners/banners.repository';
import { BannersService } from './banners/banners.service';
import { AdminPromotionsController } from './promotions/admin-promotions.controller';
import { PromotionExpiryJob } from './promotions/promotion-expiry.job';
import { PromotionsController } from './promotions/promotions.controller';
import { PromotionsRepository } from './promotions/promotions.repository';
import { PromotionsService } from './promotions/promotions.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Promotion, Banner]),
    InventoryModule,
    ProductsModule,
    ShopsModule,
    NotificationsModule,
    RedisModule,
    StorageModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [
    PromotionsController,
    AdminPromotionsController,
    BannersController,
    AdminBannersController,
  ],
  providers: [
    PromotionsRepository,
    PromotionsService,
    PromotionExpiryJob,
    BannersRepository,
    BannersService,
  ],
  exports: [PromotionsService, BannersService],
})
export class MarketingModule {}
