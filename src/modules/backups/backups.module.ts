import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SuperAdminGuard } from '../../common/guards/super-admin.guard';
import { LoggingModule } from '../../infra/logging/logging.module';
import { Backup } from './entities/backup.entity';
import { BackupsController } from './backups.controller';
import { BackupsProcessor } from './backups.processor';
import { BackupsService, DB_BACKUP_QUEUE } from './backups.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Backup]),
    BullModule.registerQueue({ name: DB_BACKUP_QUEUE }),
    LoggingModule,
  ],
  controllers: [BackupsController],
  providers: [BackupsService, BackupsProcessor, SuperAdminGuard],
})
export class BackupsModule {}
