import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { UserStatus } from '../../../common/constants/user-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class AdminListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: [UserStatus.ACTIVE, UserStatus.LOCKED] })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus.ACTIVE | UserStatus.LOCKED;
}
