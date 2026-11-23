import { Module } from '@nestjs/common';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { RegionsModule } from '../regions/regions.module';
import { SettingsModule } from '../settings/settings.module';
import { UsersModule } from '../users/users.module';
import { AccountingExportController } from './accounting-export.controller';
import { ExportLimiter, RedisExportLimiter } from './export-limiter';
import { AccountingExportService } from './accounting-export.service';

/** C2-4: accounting CSV exports for reconciliation. Read-only; reads tables through the shared DataSource. */
@Module({
  imports: [SettingsModule, RbacModule, LoggingModule, RegionsModule, UsersModule],
  controllers: [AccountingExportController],
  providers: [
    AccountingExportService,
    { provide: ExportLimiter, useClass: RedisExportLimiter },
  ],
})
export class AccountingExportModule {}
