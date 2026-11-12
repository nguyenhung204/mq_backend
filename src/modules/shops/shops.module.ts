import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { PasswordService } from '../auth/password.service';
import { Order } from '../orders/entities/order.entity';
import { UsersModule } from '../users/users.module';
import { AdminShopsController } from './admin-shops.controller';
import { AdminShopsService } from './admin-shops.service';
import { Shop } from './entities/shop.entity';
import { ShopBrandingImageService } from './shop-branding-image.service';
import { ShopDocumentService } from './shop-document.service';
import { ShopOwnerDeletedListener } from './shop-owner-deleted.listener';
import { ShopStorefrontController } from './shop-storefront.controller';
import { ShopsController } from './shops.controller';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Shop, Order]),
    UsersModule,
    NotificationsModule,
  ],
  controllers: [ShopsController, ShopStorefrontController, AdminShopsController],
  providers: [
    ShopsRepository,
    ShopsService,
    // Stateless argon2 wrapper provided locally: importing AuthModule would close
    // the cycle Shops -> Auth -> Wallet -> Finance -> Shops.
    PasswordService,
    ShopDocumentService,
    ShopBrandingImageService,
    AdminShopsService,
    ShopOwnerDeletedListener,
  ],
  exports: [ShopsService, ShopsRepository],
})
export class ShopsModule {}
