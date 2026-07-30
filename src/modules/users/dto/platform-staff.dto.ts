import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class CreatePlatformStaffDto {
  @ApiProperty({ example: 'ops.admin@example.com' })
  @IsEmail()
  email: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullName?: string;

  @ApiProperty({
    type: [String],
    enum: [UserRole.ADMIN],
    example: [UserRole.ADMIN],
    minItems: 1,
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(UserRole, { each: true })
  roles: UserRole[];
}

export class UpdatePlatformStaffRolesDto {
  @ApiProperty({
    type: [String],
    enum: [UserRole.ADMIN],
    example: [UserRole.ADMIN],
    minItems: 1,
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(UserRole, { each: true })
  roles: UserRole[];
}

export class ListPlatformStaffQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: UserStatus })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({ description: 'Search by email or fullName' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
