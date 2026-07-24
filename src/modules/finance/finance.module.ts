import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { AdminFinanceConfigController } from './config/admin-finance-config.controller';
import { FinanceConfigRepository } from './config/finance-config.repository';
import { FinanceConfigService } from './config/finance-config.service';
import { FinanceConfig } from './entities/finance-config.entity';
import { FinanceCryptoService } from './shared/finance-crypto.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([FinanceConfig]),
    RbacModule,
    LoggingModule,
  ],
  controllers: [AdminFinanceConfigController],
  providers: [
    FinanceCryptoService,
    FinanceConfigRepository,
    FinanceConfigService,
  ],
  exports: [FinanceConfigService, FinanceCryptoService],
})
export class FinanceModule {}
