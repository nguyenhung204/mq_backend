import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggingModule } from '../../infra/logging/logging.module';
import { SettingsModule } from '../settings/settings.module';
import { AdminDividendController } from './admin-dividend.controller';
import { DividendLockService } from './dividend-lock.service';
import { DividendRatesService } from './dividend-rates.service';
import { DividendReportService } from './dividend-report.service';
import { DividendSlotsService } from './dividend-slots.service';
import { DividendRate } from './entities/dividend-rate.entity';
import { DividendSlotEntry } from './entities/dividend-slot-entry.entity';

@Module({
  imports: [TypeOrmModule.forFeature([DividendRate, DividendSlotEntry]), SettingsModule, LoggingModule],
  controllers: [AdminDividendController],
  providers: [DividendLockService, DividendRatesService, DividendSlotsService, DividendReportService],
  exports: [DividendLockService, DividendReportService, DividendSlotsService],
})
export class DividendModule {}
