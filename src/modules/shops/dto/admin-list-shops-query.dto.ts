import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { ShopStatus } from '../../../common/constants/shop-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class AdminListShopsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ShopStatus })
  @IsOptional()
  @IsEnum(ShopStatus)
  status?: ShopStatus;
}
