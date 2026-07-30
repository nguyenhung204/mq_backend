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
import { AdminFinanceConfigController } from './config/admin-finance-config.controller';
import { FinanceConfigRepository } from './config/finance-config.repository';
import { FinanceConfigService } from './config/finance-config.service';
import { FinanceConfig } from './entities/finance-config.entity';
import { SellerPayoutItem } from './entities/seller-payout-item.entity';
import { SellerPayout } from './entities/seller-payout.entity';
import { LandingCostController } from './landing-cost/landing-cost.controller';
import { LandingCostService } from './landing-cost/landing-cost.service';
import { AdminSellerPayoutsController } from './payout/admin-seller-payouts.controller';
import { PayoutGatewayStub } from './payout/payout-gateway.stub';
import { SellerPayoutRepository } from './payout/seller-payout.repository';
import { SellerPayoutService } from './payout/seller-payout.service';
import { FinanceReportsController } from './reports/finance-reports.controller';
import { FinanceReportsService } from './reports/finance-reports.service';
import { FinanceCryptoService } from './shared/finance-crypto.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      FinanceConfig,
      SellerPayout,
      SellerPayoutItem,
      Order,
    ]),
    OrdersModule,
    ShopsModule,
    UsersModule,
    NotificationsModule,
    StorageModule,
    RbacModule,
    LoggingModule,
  ],
  controllers: [
    AdminFinanceConfigController,
    AdminSellerPayoutsController,
    LandingCostController,
    FinanceReportsController,
  ],
  providers: [
    FinanceCryptoService,
    FinanceConfigRepository,
    FinanceConfigService,
    SellerPayoutRepository,
    SellerPayoutService,
    PayoutGatewayStub,
    LandingCostService,
    FinanceReportsService,
  ],
  exports: [
    FinanceConfigService,
    SellerPayoutService,
    LandingCostService,
    FinanceReportsService,
  ],
})
export class FinanceModule {}
