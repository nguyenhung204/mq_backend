import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from '../orders/entities/order.entity';
import { Shop } from '../shops/entities/shop.entity';
import { User } from '../users/entities/user.entity';
import { UsersModule } from '../users/users.module';
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsService } from './admin-notifications.service';
import { Notification } from './entities/notification.entity';
import { NotificationTarget } from './entities/notification-target.entity';
import { NotificationUser } from './entities/notification-user.entity';
import { NotificationCenter } from './notification-center.service';
import { NotificationEnricherService } from './notification-enricher.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Notification,
      NotificationTarget,
      NotificationUser,
      Order,
      Shop,
      User,
    ]),
    forwardRef(() => UsersModule),
  ],
  controllers: [NotificationsController, AdminNotificationsController],
  providers: [
    NotificationsRepository,
    NotificationsService,
    NotificationEnricherService,
    NotificationCenter,
    AdminNotificationsService,
  ],
  exports: [
    NotificationsService,
    NotificationsRepository,
    NotificationCenter,
  ],
})
export class NotificationsModule {}
