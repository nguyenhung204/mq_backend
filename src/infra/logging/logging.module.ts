import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditFileStore } from './audit-file.store';
import { AuditLog } from './audit-log.entity';
import { AuditLogRepository } from './audit-log.repository';
import { AuditLogger } from './audit-logger';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog])],
  providers: [AuditFileStore, AuditLogRepository, AuditLogger],
  exports: [AuditFileStore, AuditLogRepository, AuditLogger],
})
export class LoggingModule {}
