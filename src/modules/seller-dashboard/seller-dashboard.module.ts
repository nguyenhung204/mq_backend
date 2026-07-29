import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { Variant } from '../inventory/entities/variant.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderItem } from '../orders/entities/order-item.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Product } from '../products/entities/product.entity';
import { ShopsModule } from '../shops/shops.module';
import { SellerDashboardController } from './seller-dashboard.controller';
import { SellerDashboardRepository } from './seller-dashboard.repository';
import { SellerDashboardService } from './seller-dashboard.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Order, OrderItem, RmaRequest, Variant, Product]),
    RbacModule,
    ShopsModule,
  ],
  controllers: [SellerDashboardController],
  providers: [SellerDashboardRepository, SellerDashboardService],
})
export class SellerDashboardModule {}
