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
import { MarketingAsset } from './entities/marketing-asset.entity';
import { MarketingFolder } from './entities/marketing-folder.entity';
import { Promotion } from './entities/promotion.entity';
import { AdminBannersController } from './banners/admin-banners.controller';
import { BannersController } from './banners/banners.controller';
import { BannersRepository } from './banners/banners.repository';
import { BannersService } from './banners/banners.service';
import { AdminMediaController } from './media/admin-media.controller';
import { MediaController } from './media/media.controller';
import { MediaRepository } from './media/media.repository';
import { MediaService } from './media/media.service';
import { AdminPromotionsController } from './promotions/admin-promotions.controller';
import { PromotionExpiryJob } from './promotions/promotion-expiry.job';
import { PromotionsController } from './promotions/promotions.controller';
import { PromotionsRepository } from './promotions/promotions.repository';
import { PromotionsService } from './promotions/promotions.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Promotion,
      Banner,
      MarketingFolder,
      MarketingAsset,
    ]),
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
    MediaController,
    AdminMediaController,
  ],
  providers: [
    PromotionsRepository,
    PromotionsService,
    PromotionExpiryJob,
    BannersRepository,
    BannersService,
    MediaRepository,
    MediaService,
  ],
  exports: [PromotionsService, BannersService, MediaService],
})
export class MarketingModule {}
