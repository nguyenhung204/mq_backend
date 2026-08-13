import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import { RmaStatus } from '../../../common/constants/rma-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class ListRmaQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RmaStatus })
  @IsOptional()
  @IsEnum(RmaStatus)
  status?: RmaStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  escalated?: boolean;
}
