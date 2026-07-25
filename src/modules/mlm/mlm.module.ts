import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { UsersModule } from '../users/users.module';
import { WalletModule } from '../wallet/wallet.module';
import { MlmClosure } from './entities/mlm-closure.entity';
import { MlmClosureService } from './mlm-closure.service';
import { MlmController } from './mlm.controller';
import { MlmOpsService } from './mlm-ops.service';
import { MlmService } from './mlm.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([MlmClosure]),
    UsersModule,
    forwardRef(() => WalletModule),
    RbacModule,
  ],
  controllers: [MlmController],
  providers: [MlmClosureService, MlmService, MlmOpsService],
  exports: [MlmClosureService, MlmService, MlmOpsService],
})
export class MlmModule {}
