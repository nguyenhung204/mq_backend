import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { AuditLog } from '../../infra/logging/audit-log.entity';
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
import { FxModule } from '../fx/fx.module';
import { SettingsModule } from '../settings/settings.module';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionReportService } from './commission-report.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { CommissionPeriodMark } from './entities/commission-period-mark.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from './entities/quarterly-rank-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from './entities/settlement-batch.entity';
import { AdminCommissionPeriodsController } from './admin-commission-periods.controller';
import { CommissionLateOrdersService } from './commission-late-orders.service';
import { CommissionPeriodMarksService } from './commission-period-marks.service';
import { MlmCommissionsController } from './mlm-commissions.controller';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';
import { ReferralCommissionListener } from './referral-commission.listener';
import { OrderRefundCommissionListener } from './order-refund-commission.listener';

@Module({
  imports: [
    SettingsModule,
    TypeOrmModule.forFeature([
      CommissionLedger,
      CommissionPeriodMark,
      MonthlyVolumeSnapshot,
      SettlementBatch,
      GlobalFundSettlement,
      QuarterlyRankSnapshot,
      QuarterlyFxLock,
      MlmRankConfig,
      MlmClosure,
      Order,
      User,
      AuditLog,
    ]),
    UsersModule,
    WalletModule,
    MlmModule,
    FinanceModule,
    FxModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [
    MlmCommissionsController,
    AdminMlmController,
    AdminCommissionPeriodsController,
  ],
  providers: [
    CommissionLedgerService,
    CommissionReportService,
    CommissionPeriodMarksService,
    CommissionLateOrdersService,
    ReferralCommissionListener,
    OrderRefundCommissionListener,
    MonthlyCommissionJob,
    QuarterlyGlobalFundJob,
  ],
  exports: [
    CommissionLedgerService,
    CommissionReportService,
    MonthlyCommissionJob,
    QuarterlyGlobalFundJob,
  ],
})
export class CommissionModule implements OnModuleInit {
  constructor(private readonly ranks: MlmRankConfigService) {}

  async onModuleInit() {
    await this.ranks.ensureSeeded();
  }
}
