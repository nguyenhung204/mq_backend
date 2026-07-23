import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { OrderStatus } from '../../../common/constants/order-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

/** Which inbox for dual-role accounts (BUYER+SELLER). */
export enum OrderListView {
  BUYER = 'buyer',
  SHOP = 'shop',
}

export class ListOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({
    enum: OrderListView,
    description:
      'buyer = my purchases; shop = orders for my shop. Dual-role: pass explicitly — default uses highest scope (SHOP).',
  })
  @IsOptional()
  @IsEnum(OrderListView)
  view?: OrderListView;
}
