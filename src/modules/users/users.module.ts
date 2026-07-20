import { Module } from '@nestjs/common';
import { StorageService } from '../../common/storage/storage.service';
import { AuthModule } from '../auth/auth.module';
import { AuditService } from './audit.service';
import { UsersAdminController } from './users-admin.controller';
import { UsersController } from './users.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  imports: [AuthModule],
  controllers: [UsersController, UsersAdminController],
  providers: [UsersService, UsersRepository, AuditService, StorageService],
  exports: [UsersService, UsersRepository, AuditService],
})
export class UsersModule {}
