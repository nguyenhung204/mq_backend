import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from './audit-log.entity';
import { AuditLogRepository } from './audit-log.repository';
import { AuditLogger } from './audit-logger';
import { AuditCleanupJob } from './audit-cleanup.job';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog])],
  providers: [AuditLogRepository, AuditLogger, AuditCleanupJob],
  exports: [AuditLogRepository, AuditLogger],
})
export class LoggingModule {}
