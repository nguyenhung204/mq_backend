import { Global, Module } from '@nestjs/common';
import { AuditFileStore } from './audit-file.store';
import { AuditLogger } from './audit-logger';

@Global()
@Module({
  providers: [AuditFileStore, AuditLogger],
  exports: [AuditFileStore, AuditLogger],
})
export class LoggingModule {}
