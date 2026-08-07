import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersModule } from '../users/users.module';
import { WalletModule } from '../wallet/wallet.module';
import { MlmClosure } from './entities/mlm-closure.entity';
import { MlmRankConfig } from './entities/mlm-rank-config.entity';
import { MlmRankPromotionRule } from './entities/mlm-rank-promotion-rule.entity';
import { MlmClosureService } from './mlm-closure.service';
import { MlmController } from './mlm.controller';
import { MlmOpsService } from './mlm-ops.service';
import { MlmRankConfigService } from './mlm-rank-config.service';
import { MlmRankPromotionRuleRepository } from './mlm-rank-promotion-rule.repository';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';
import { MlmService } from './mlm.service';
import { MlmUserDeletedListener } from './mlm-user-deleted.listener';
import { RankReconcileJob } from './rank-reconcile.job';

@Module({
  imports: [
    TypeOrmModule.forFeature([CommissionLedger, MlmClosure, MlmRankConfig, MlmRankPromotionRule, Order, User]),
    UsersModule,
    forwardRef(() => WalletModule),
    RbacModule,
    LoggingModule,
  ],
  controllers: [MlmController],
  providers: [
    MlmClosureService,
    MlmService,
    MlmOpsService,
    MlmRankConfigService,
    MlmRankPromotionRuleRepository,
    MlmRankPromotionService,
    RankReconcileJob,
    MlmUserDeletedListener,
  ],
  exports: [
    MlmClosureService,
    MlmService,
    MlmOpsService,
    MlmRankConfigService,
    MlmRankPromotionRuleRepository,
    MlmRankPromotionService,
  ],
})
export class MlmModule {}
