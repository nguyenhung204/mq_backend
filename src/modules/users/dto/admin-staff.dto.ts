import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { UserRole } from '../../../common/constants/user-role';

export class CreateStaffDto {
  @ApiProperty({ example: 'warehouse.staff@example.com' })
  @IsEmail()
  email: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullName?: string;

  @ApiProperty({
    enum: [UserRole.WAREHOUSE, UserRole.CS, UserRole.ACCOUNTANT],
    example: UserRole.WAREHOUSE,
  })
  @IsEnum(UserRole)
  role: UserRole;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  shopId: string;
}

export class UpdateStaffRolesDto {
  @ApiProperty({
    type: [String],
    enum: [UserRole.WAREHOUSE, UserRole.CS, UserRole.ACCOUNTANT],
    example: [UserRole.WAREHOUSE],
    minItems: 1,
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(UserRole, { each: true })
  roles: UserRole[];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shopId?: string;
}

export class ListStaffQueryDto {
  @ApiPropertyOptional({ description: 'Search by email or fullName' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shopId?: string;

  @ApiPropertyOptional({
    enum: [
      UserRole.BUYER,
      UserRole.WAREHOUSE,
      UserRole.CS,
      UserRole.ACCOUNTANT,
    ],
  })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}
