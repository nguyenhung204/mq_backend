import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SuperAdminGuard } from '../../common/guards/super-admin.guard';
import { LoggingModule } from '../../infra/logging/logging.module';
import { RbacPermissionOverride } from './entities/rbac-permission-override.entity';
import { RbacMatrixController } from './rbac-matrix.controller';
import { RbacMatrixService } from './rbac-matrix.service';

@Module({
  imports: [TypeOrmModule.forFeature([RbacPermissionOverride]), LoggingModule],
  controllers: [RbacMatrixController],
  providers: [RbacMatrixService, SuperAdminGuard],
  exports: [RbacMatrixService],
})
export class RbacAdminModule {}
