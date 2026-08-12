import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggingModule } from '../../infra/logging/logging.module';
import { AdminFxController } from './admin-fx.controller';
import { FxRate } from './entities/fx-rate.entity';
import { FxController } from './fx.controller';
import { FxRateRepository } from './fx-rate.repository';
import { FxService } from './fx.service';

@Module({
  imports: [TypeOrmModule.forFeature([FxRate]), LoggingModule],
  controllers: [FxController, AdminFxController],
  providers: [FxRateRepository, FxService],
  exports: [FxService],
})
export class FxModule {}
