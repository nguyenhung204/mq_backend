import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { UsersModule } from '../users/users.module';
import { MlmClosure } from './entities/mlm-closure.entity';
import { MlmClosureService } from './mlm-closure.service';
import { MlmController } from './mlm.controller';
import { MlmService } from './mlm.service';

@Module({
  imports: [TypeOrmModule.forFeature([MlmClosure]), UsersModule, RbacModule],
  controllers: [MlmController],
  providers: [MlmClosureService, MlmService],
  exports: [MlmClosureService, MlmService],
})
export class MlmModule {}
