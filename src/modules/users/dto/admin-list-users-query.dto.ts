import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserStatus } from '../../../common/constants/user-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class AdminListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: [UserStatus.ACTIVE, UserStatus.LOCKED, UserStatus.PENDING_ACTIVATION] })
  @IsOptional()
  @IsEnum([UserStatus.ACTIVE, UserStatus.LOCKED, UserStatus.PENDING_ACTIVATION])
  status?: UserStatus.ACTIVE | UserStatus.LOCKED | UserStatus.PENDING_ACTIVATION;

  @ApiPropertyOptional({ description: 'Search by email or fullName; an exact user id also matches' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: 'Also return ADMIN / SUPER_ADMIN accounts (account pickers of export filters and manual orders)' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  includeStaff?: boolean;
}
