import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { Variant } from '../inventory/entities/variant.entity';
import { MlmModule } from '../mlm/mlm.module';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from '../mlm/entities/mlm-rank-config.entity';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { AdminMlmController } from '../mlm/admin-mlm.controller';
import { OrderItem } from '../orders/entities/order-item.entity';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersModule } from '../users/users.module';
import { WalletModule } from '../wallet/wallet.module';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { MlmCommissionsController } from './mlm-commissions.controller';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { ReferralCommissionListener } from './referral-commission.listener';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CommissionLedger,
      MonthlyVolumeSnapshot,
      MlmRankConfig,
      MlmClosure,
      Order,
      OrderItem,
      Variant,
      User,
    ]),
    UsersModule,
    WalletModule,
    MlmModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [MlmCommissionsController, AdminMlmController],
  providers: [
    CommissionLedgerService,
    ReferralCommissionListener,
    MonthlyCommissionJob,
    MlmRankConfigService,
  ],
  exports: [CommissionLedgerService, MonthlyCommissionJob, MlmRankConfigService],
})
export class CommissionModule implements OnModuleInit {
  constructor(private readonly ranks: MlmRankConfigService) {}

  async onModuleInit() {
    await this.ranks.ensureSeeded();
  }
}
