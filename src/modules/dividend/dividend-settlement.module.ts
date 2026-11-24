import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggingModule } from '../../infra/logging/logging.module';
import { RbacModule } from '../../common/rbac/rbac.module';
import { FinanceModule } from '../finance/finance.module';
import { FxModule } from '../fx/fx.module';
import { WalletModule } from '../wallet/wallet.module';
import { AdminDividendSettlementController } from './admin-dividend-settlement.controller';
import { DividendArmingListener } from './dividend-arming.listener';
import { DividendAutoCreditJob } from './dividend-auto-credit.job';
import { DividendCreditsController } from './dividend-credits.controller';
import { DividendMyEstimateController } from './dividend-my-estimate.controller';
import { DividendMyEstimateService } from './dividend-my-estimate.service';
import { DividendSettlementQueryService } from './dividend-settlement-query.service';
import { DividendSettlementService } from './dividend-settlement.service';
import { DividendModule } from './dividend.module';
import { DividendSettlement } from './entities/dividend-settlement.entity';
import { DividendSettlementItem } from './entities/dividend-settlement-item.entity';

/**
 * C5: automatic dividend credit. A module of its own (not DividendModule) because it needs the wallet, finance and fx modules,
 * and OrdersModule imports DividendModule: adding them there could close an import cycle.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([DividendSettlement, DividendSettlementItem]),
    DividendModule,
    WalletModule,
    FinanceModule,
    FxModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [AdminDividendSettlementController, DividendCreditsController, DividendMyEstimateController],
  providers: [DividendSettlementService, DividendSettlementQueryService, DividendMyEstimateService, DividendAutoCreditJob, DividendArmingListener],
})
export class DividendSettlementModule {}
