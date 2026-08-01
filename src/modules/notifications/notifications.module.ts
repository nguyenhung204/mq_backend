import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from '../orders/entities/order.entity';
import { Shop } from '../shops/entities/shop.entity';
import { User } from '../users/entities/user.entity';
import { Notification } from './entities/notification.entity';
import { NotificationEnricherService } from './notification-enricher.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

@Module({
  imports: [TypeOrmModule.forFeature([Notification, Order, Shop, User])],
  controllers: [NotificationsController],
  providers: [NotificationsRepository, NotificationsService, NotificationEnricherService],
  exports: [NotificationsService, NotificationsRepository],
})
export class NotificationsModule {}
