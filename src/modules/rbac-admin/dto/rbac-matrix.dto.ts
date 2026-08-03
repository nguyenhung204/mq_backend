import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';

export class RbacMatrixCellDto {
  @ApiProperty({ enum: UserRole })
  @IsEnum(UserRole)
  role: UserRole;

  @ApiProperty({ enum: Permission })
  @IsEnum(Permission)
  permission: Permission;

  @ApiPropertyOptional({
    enum: PermissionScope,
    description: 'New scope for this cell (required unless clear=true)',
  })
  @IsOptional()
  @IsEnum(PermissionScope)
  scope?: PermissionScope;

  @ApiPropertyOptional({
    description: 'When true, remove the override for this cell (revert to default)',
  })
  @IsOptional()
  @IsBoolean()
  clear?: boolean;
}

export class UpsertRbacMatrixOverridesDto {
  @ApiProperty({ type: [RbacMatrixCellDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RbacMatrixCellDto)
  cells: RbacMatrixCellDto[];
}
