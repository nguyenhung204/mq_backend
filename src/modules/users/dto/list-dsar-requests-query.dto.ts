import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { DsarRequestStatus } from '../entities/dsar-request.entity';

export class ListDsarRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DsarRequestStatus })
  @IsOptional()
  @IsEnum(DsarRequestStatus)
  status?: DsarRequestStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetUserId?: string;
}
