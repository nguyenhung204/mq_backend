import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProductsModule } from '../products/products.module';
import { ShopsModule } from '../shops/shops.module';
import { Promotion } from './entities/promotion.entity';
import { AdminPromotionsController } from './promotions/admin-promotions.controller';
import { PromotionExpiryJob } from './promotions/promotion-expiry.job';
import { PromotionsController } from './promotions/promotions.controller';
import { PromotionsRepository } from './promotions/promotions.repository';
import { PromotionsService } from './promotions/promotions.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Promotion]),
    InventoryModule,
    ProductsModule,
    ShopsModule,
    NotificationsModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [PromotionsController, AdminPromotionsController],
  providers: [PromotionsRepository, PromotionsService, PromotionExpiryJob],
  exports: [PromotionsService],
})
export class MarketingModule {}
