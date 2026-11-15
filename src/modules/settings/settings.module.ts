import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggingModule } from '../../infra/logging/logging.module';
import { AdminSettingsController } from './admin-settings.controller';
import { SystemSettingHistory } from './entities/system-setting-history.entity';
import { SystemSetting } from './entities/system-setting.entity';
import { SettingsService } from './settings.service';

@Module({
  imports: [TypeOrmModule.forFeature([SystemSetting, SystemSettingHistory]), LoggingModule],
  controllers: [AdminSettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
