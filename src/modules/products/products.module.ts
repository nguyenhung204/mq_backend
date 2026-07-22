import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { AdminCategoriesController } from './admin-categories.controller';
import { AdminProductsController } from './admin-products.controller';
import { AdminProductsService } from './admin-products.service';
import { CategoriesController } from './categories.controller';
import { CategoriesRepository } from './categories.repository';
import { CategoriesService } from './categories.service';
import { Category } from './entities/category.entity';
import { Product } from './entities/product.entity';
import { ListingController } from './listing.controller';
import { ListingService } from './listing.service';
import { ProductImageService } from './product-image.service';
import { ProductsController } from './products.controller';
import { ProductsRepository } from './products.repository';
import { ProductsService } from './products.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Product, Category]),
    ShopsModule,
    UsersModule,
    NotificationsModule,
  ],
  controllers: [
    CategoriesController,
    AdminCategoriesController,
    ListingController,
    ProductsController,
    AdminProductsController,
  ],
  providers: [
    CategoriesRepository,
    CategoriesService,
    ProductsRepository,
    ProductsService,
    AdminProductsService,
    ListingService,
    ProductImageService,
  ],
  exports: [
    TypeOrmModule,
    CategoriesService,
    CategoriesRepository,
    ProductsService,
    ProductsRepository,
  ],
})
export class ProductsModule {}
