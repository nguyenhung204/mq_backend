import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  OrderStatus,
  SHIPPING_PROGRESS_STATUSES,
} from '../../../common/constants/order-status';

export class UpdateOrderStatusDto {
  @ApiProperty({
    enum: SHIPPING_PROGRESS_STATUSES,
    example: OrderStatus.CONFIRMED,
  })
  @IsIn([...SHIPPING_PROGRESS_STATUSES])
  status: OrderStatus;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
