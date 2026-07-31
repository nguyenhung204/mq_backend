import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { InventorySlipStatus } from '../../../common/constants/inventory-slip-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class ListSlipsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: InventorySlipStatus })
  @IsOptional()
  @IsEnum(InventorySlipStatus)
  status?: InventorySlipStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Shop ID (WAREHOUSE/ADMIN: specify any shop; SELLER: ignored)',
  })
  @IsOptional()
  @IsString()
  shopId?: string;
}
