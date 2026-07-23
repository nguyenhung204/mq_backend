import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InventoryModule } from '../inventory/inventory.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { AdminProductsController } from './admin/admin-products.controller';
import { AdminProductsService } from './admin/admin-products.service';
import { ProductsController } from './catalog/products.controller';
import { ProductsRepository } from './catalog/products.repository';
import { ProductsService } from './catalog/products.service';
import { AdminCategoriesController } from './categories/admin-categories.controller';
import { CategoriesController } from './categories/categories.controller';
import { CategoriesRepository } from './categories/categories.repository';
import { CategoriesService } from './categories/categories.service';
import { Category } from './entities/category.entity';
import { Product } from './entities/product.entity';
import { ProductGalleryService } from './gallery/product-gallery.service';
import { ProductImageService } from './gallery/product-image.service';
import { ListingController } from './listing/listing.controller';
import { ListingService } from './listing/listing.service';
import { ProductAccessService } from './shared/product-access.service';
import { ProductVariantService } from './variants/product-variant.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Product, Category]),
    InventoryModule,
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
    ProductAccessService,
    ProductsService,
    ProductVariantService,
    ProductGalleryService,
    ProductImageService,
    AdminProductsService,
    ListingService,
  ],
  exports: [
    TypeOrmModule,
    CategoriesService,
    CategoriesRepository,
    ProductsService,
    ProductsRepository,
    ProductAccessService,
  ],
})
export class ProductsModule {}
