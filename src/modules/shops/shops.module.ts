import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AdminShopsController } from './admin-shops.controller';
import { AdminShopsService } from './admin-shops.service';
import { Shop } from './entities/shop.entity';
import { ShopDocumentService } from './shop-document.service';
import { ShopsController } from './shops.controller';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Shop]),
    UsersModule,
    NotificationsModule,
  ],
  controllers: [ShopsController, AdminShopsController],
  providers: [
    ShopsRepository,
    ShopsService,
    ShopDocumentService,
    AdminShopsService,
  ],
  exports: [ShopsService, ShopsRepository],
})
export class ShopsModule {}
