import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { LoggingModule } from '../../infra/logging/logging.module';
import { StorageModule } from '../../infra/storage/storage.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { Order } from '../orders/entities/order.entity';
import { OrdersModule } from '../orders/orders.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { WalletModule } from '../wallet/wallet.module';
import { AdminFinanceConfigController } from './config/admin-finance-config.controller';
import { FinanceConfigRepository } from './config/finance-config.repository';
import { FinanceConfigService } from './config/finance-config.service';
import { FinanceConfig } from './entities/finance-config.entity';
import { SellerPayoutItem } from './entities/seller-payout-item.entity';
import { SellerPayout } from './entities/seller-payout.entity';
import { PlatformFeePeriodMark } from './entities/platform-fee-period-mark.entity';
import { LandingCostController } from './landing-cost/landing-cost.controller';
import { LandingCostService } from './landing-cost/landing-cost.service';
import { AdminSellerPayoutsController } from './payout/admin-seller-payouts.controller';
import { SellerPayoutRepository } from './payout/seller-payout.repository';
import { SellerPayoutService } from './payout/seller-payout.service';
import { FinanceReportsController } from './reports/finance-reports.controller';
import { FinanceReportsService } from './reports/finance-reports.service';
import { AdminPlatformFeePeriodsController } from './period-marks/admin-platform-fee-periods.controller';
import { PlatformFeePeriodMarksService } from './period-marks/platform-fee-period-marks.service';
import { FinanceCryptoService } from './shared/finance-crypto.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      FinanceConfig,
      SellerPayout,
      SellerPayoutItem,
      PlatformFeePeriodMark,
      Order,
    ]),
    OrdersModule,
    ShopsModule,
    UsersModule,
    NotificationsModule,
    StorageModule,
    RbacModule,
    LoggingModule,
    WalletModule,
  ],
  controllers: [
    AdminFinanceConfigController,
    AdminSellerPayoutsController,
    LandingCostController,
    FinanceReportsController,
    AdminPlatformFeePeriodsController,
  ],
  providers: [
    FinanceCryptoService,
    FinanceConfigRepository,
    FinanceConfigService,
    SellerPayoutRepository,
    SellerPayoutService,
    LandingCostService,
    FinanceReportsService,
    PlatformFeePeriodMarksService,
  ],
  exports: [
    FinanceConfigService,
    SellerPayoutService,
    LandingCostService,
    FinanceReportsService,
    PlatformFeePeriodMarksService,
  ],
})
export class FinanceModule {}
