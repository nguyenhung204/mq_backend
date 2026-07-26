import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggingModule } from '../../infra/logging/logging.module';
import { StorageModule } from '../../infra/storage/storage.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderItem } from '../orders/entities/order-item.entity';
import { Order } from '../orders/entities/order.entity';
import { Product } from '../products/entities/product.entity';
import { ProductsModule } from '../products/products.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { AdminReviewsController } from './admin-reviews.controller';
import { ProductReviewReply } from './entities/product-review-reply.entity';
import { ProductReview } from './entities/product-review.entity';
import { ProductReviewRepliesRepository } from './product-review-replies.repository';
import { ProductReviewsRepository } from './product-reviews.repository';
import { PublicReviewsController } from './public-reviews.controller';
import { ReviewImageService } from './review-image.service';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProductReview,
      ProductReviewReply,
      Product,
      Order,
      OrderItem,
    ]),
    ProductsModule,
    ShopsModule,
    UsersModule,
    NotificationsModule,
    LoggingModule,
    StorageModule,
  ],
  controllers: [ReviewsController, PublicReviewsController, AdminReviewsController],
  providers: [
    ProductReviewsRepository,
    ProductReviewRepliesRepository,
    ReviewImageService,
    ReviewsService,
  ],
  exports: [ReviewsService, ProductReviewsRepository],
})
export class ReviewsModule {}
