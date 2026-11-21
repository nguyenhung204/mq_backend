import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, MaxLength, MinLength, IsString } from 'class-validator';
import { UserStatus } from '../../../common/constants/user-status';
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
  @IsIn([UserStatus.ACTIVE, UserStatus.LOCKED, UserStatus.PENDING_ACTIVATION]) // an unknown value used to be ignored silently (200, no filter)
  status?: string;
}
