import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class CsSearchCustomersQueryDto extends PaginationQueryDto {
  @ApiProperty({ description: 'Search by email or fullName (min 2 chars)' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  q: string;

  @ApiPropertyOptional({ description: 'Filter by status: ACTIVE or LOCKED' })
  @IsOptional()
  @IsString()
  status?: string;
}
