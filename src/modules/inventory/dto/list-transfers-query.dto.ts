import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { InventoryTransferStatus } from '../../../common/constants/inventory-transfer-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class ListTransfersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: InventoryTransferStatus })
  @IsOptional()
  @IsEnum(InventoryTransferStatus)
  status?: InventoryTransferStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter by source warehouse' })
  @IsOptional()
  @IsUUID()
  fromWarehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter by destination warehouse' })
  @IsOptional()
  @IsUUID()
  toWarehouseId?: string;
}
