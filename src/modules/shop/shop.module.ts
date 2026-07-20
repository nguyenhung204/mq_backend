import { Module } from '@nestjs/common';
import { NotificationModule } from '../../common/notification/notification.module';
import { StorageService } from '../../common/storage/storage.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { ShopAdminController } from './shop-admin.controller';
import { ShopController } from './shop.controller';
import { ShopNotificationService } from './shop-notification.service';
import { ShopReminderProcessor } from './shop-reminder.processor';
import { ShopRepository } from './shop.repository';
import { ShopService } from './shop.service';
import { ShopPrismaStore } from './persistence/shop-prisma.store';

@Module({
  imports: [AuthModule, UsersModule, PrismaModule, NotificationModule],
  controllers: [ShopController, ShopAdminController],
  providers: [
    ShopPrismaStore,
    ShopService,
    ShopRepository,
    ShopNotificationService,
    ShopReminderProcessor,
    StorageService,
  ],
  exports: [
    ShopPrismaStore,
    ShopService,
    ShopRepository,
    ShopReminderProcessor,
    ShopNotificationService,
  ],
})
export class ShopModule {}
