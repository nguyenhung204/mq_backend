import { Module } from '@nestjs/common';
import { AuthModule } from '../../modules/auth/auth.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationArchiveService } from './notification-archive.service';
import { NotificationController } from './notification.controller';
import { NotificationHubService } from './notification-hub.service';
import { NotificationRealtimeService } from './notification-realtime.service';
import { NotificationPrismaStore } from './persistence/notification-prisma.store';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [NotificationController],
  providers: [
    NotificationRealtimeService,
    NotificationPrismaStore,
    NotificationHubService,
    NotificationArchiveService,
  ],
  exports: [NotificationHubService, NotificationRealtimeService, NotificationPrismaStore],
})
export class NotificationModule {}
