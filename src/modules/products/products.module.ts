import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ShopsModule } from '../shops/shops.module';
import { AdminCategoriesController } from './admin-categories.controller';
import { CategoriesController } from './categories.controller';
import { CategoriesRepository } from './categories.repository';
import { CategoriesService } from './categories.service';
import { Category } from './entities/category.entity';
import { Product } from './entities/product.entity';
import { ProductsController } from './products.controller';
import { ProductsRepository } from './products.repository';
import { ProductsService } from './products.service';

@Module({
  imports: [TypeOrmModule.forFeature([Product, Category]), ShopsModule],
  controllers: [
    CategoriesController,
    AdminCategoriesController,
    ProductsController,
  ],
  providers: [
    CategoriesRepository,
    CategoriesService,
    ProductsRepository,
    ProductsService,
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
