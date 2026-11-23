import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { FinanceConfig } from '../finance/entities/finance-config.entity';
import { SellerPayout } from '../finance/entities/seller-payout.entity';
import { Promotion } from '../marketing/entities/promotion.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { SellerSettlement } from '../orders/entities/seller-settlement.entity';
import { Product } from '../products/entities/product.entity';
import { Shop } from '../shops/entities/shop.entity';
import { DsarRequest } from '../users/entities/dsar-request.entity';
import { User } from '../users/entities/user.entity';
import { UsersModule } from '../users/users.module';
import { PayoutRequest } from '../wallet/entities/payout-request.entity';
import { AdminDashboardController } from './admin-dashboard.controller';
import { AdminDashboardRepository } from './admin-dashboard.repository';
import { AdminDashboardService } from './admin-dashboard.service';
import { CronJobsService } from './cron-jobs.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Shop,
      Product,
      Order,
      RmaRequest,
      SellerSettlement,
      SellerPayout,
      PayoutRequest,
      Promotion,
      DsarRequest,
      User,
      FinanceConfig,
    ]),
    RbacModule,
    UsersModule,
  ],
  controllers: [AdminDashboardController],
  providers: [AdminDashboardRepository, AdminDashboardService, CronJobsService],
})
export class AdminDashboardModule {}
