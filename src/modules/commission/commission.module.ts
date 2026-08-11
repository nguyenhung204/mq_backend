import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { FinanceModule } from '../finance/finance.module';
import { AdminMlmController } from '../mlm/admin-mlm.controller';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from '../mlm/entities/mlm-rank-config.entity';
import { MlmModule } from '../mlm/mlm.module';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersModule } from '../users/users.module';
import { WalletModule } from '../wallet/wallet.module';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionReportService } from './commission-report.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from './entities/settlement-batch.entity';
import { MlmCommissionsController } from './mlm-commissions.controller';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { ReferralCommissionListener } from './referral-commission.listener';
import { ReferralCommissionReversalListener } from './referral-commission-reversal.listener';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CommissionLedger,
      MonthlyVolumeSnapshot,
      SettlementBatch,
      GlobalFundSettlement,
      MlmRankConfig,
      MlmClosure,
      Order,
      User,
    ]),
    UsersModule,
    WalletModule,
    MlmModule,
    FinanceModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [MlmCommissionsController, AdminMlmController],
  providers: [
    CommissionLedgerService,
    CommissionReportService,
    ReferralCommissionListener,
    ReferralCommissionReversalListener,
    MonthlyCommissionJob,
  ],
  exports: [CommissionLedgerService, CommissionReportService, MonthlyCommissionJob],
})
export class CommissionModule implements OnModuleInit {
  constructor(private readonly ranks: MlmRankConfigService) {}

  async onModuleInit() {
    await this.ranks.ensureSeeded();
  }
}
