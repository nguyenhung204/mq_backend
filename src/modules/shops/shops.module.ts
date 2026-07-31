import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AdminShopsController } from './admin-shops.controller';
import { AdminShopsService } from './admin-shops.service';
import { Shop } from './entities/shop.entity';
import { ShopBankInfoReminderListener } from './shop-bank-info-reminder.listener';
import { ShopBrandingImageService } from './shop-branding-image.service';
import { ShopDocumentService } from './shop-document.service';
import { ShopOwnerDeletedListener } from './shop-owner-deleted.listener';
import { ShopStorefrontController } from './shop-storefront.controller';
import { ShopsController } from './shops.controller';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Shop]),
    UsersModule,
    NotificationsModule,
  ],
  controllers: [ShopsController, ShopStorefrontController, AdminShopsController],
  providers: [
    ShopsRepository,
    ShopsService,
    ShopDocumentService,
    ShopBrandingImageService,
    AdminShopsService,
    ShopBankInfoReminderListener,
    ShopOwnerDeletedListener,
  ],
  exports: [ShopsService, ShopsRepository],
})
export class ShopsModule {}
