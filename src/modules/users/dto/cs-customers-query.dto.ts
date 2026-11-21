import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class CsSearchCustomersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search by email or fullName (min 2 chars)' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: 'Filter by status: ACTIVE, LOCKED or PENDING_ACTIVATION' })
  @IsOptional()
  @IsString()
  status?: string;
}
