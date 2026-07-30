import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserStatus } from '../../../common/constants/user-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class AdminListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: [UserStatus.ACTIVE, UserStatus.LOCKED] })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus.ACTIVE | UserStatus.LOCKED;

  @ApiPropertyOptional({ description: 'Search by email or fullName' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
