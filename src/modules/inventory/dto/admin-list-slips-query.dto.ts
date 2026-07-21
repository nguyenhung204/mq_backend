import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { InventorySlipStatus } from '../../../common/constants/inventory-slip-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class AdminListSlipsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: InventorySlipStatus })
  @IsOptional()
  @IsEnum(InventorySlipStatus)
  status?: InventorySlipStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter by shop' })
  @IsOptional()
  @IsUUID()
  shopId?: string;
}
