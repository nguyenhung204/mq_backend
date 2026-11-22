import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { NoNul } from '../../../common/decorators/no-nul.decorator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export const SUB_ACCOUNT_REASON_MIN = 3;
export const SUB_ACCOUNT_REASON_MAX = 500;

/** Owner creates a sub-account under his own account. */
export class CreateSubAccountDto {
  @ApiProperty({
    format: 'email',
    description: 'Unique login email of the sub-account (its own identity; the password is set through the emailed reset code)',
  })
  @Transform(trim)
  @IsEmail()
  @MaxLength(320)
  email: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @NoNul()
  @MinLength(1)
  @MaxLength(200)
  fullName?: string;

  @ApiPropertyOptional({
    maxLength: 8,
    example: 'VN',
    description: 'Region of the sub-account (TW, VN, MY, SG). NOT inherited from the owner: default TW. Unknown or off: 400 REGION_INVALID.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  regionCode?: string;
}

/** Staff create a sub-account under any account: same body plus a mandatory reason. */
export class AdminCreateSubAccountDto extends CreateSubAccountDto {
  @ApiProperty({ minLength: SUB_ACCOUNT_REASON_MIN, maxLength: SUB_ACCOUNT_REASON_MAX })
  @Transform(trim)
  @IsString()
  @NoNul()
  @IsNotEmpty()
  @MinLength(SUB_ACCOUNT_REASON_MIN)
  @MaxLength(SUB_ACCOUNT_REASON_MAX)
  reason: string;
}

/** Admin tree read: how deep and how many rows. */
export class SubAccountTreeQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  maxDepth: number = 20;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000, default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit: number = 200;
}

/** Staff discard an unclaimed sub-account: the reason is mandatory. */
export class DiscardPendingDto {
  @ApiProperty({ minLength: SUB_ACCOUNT_REASON_MIN, maxLength: SUB_ACCOUNT_REASON_MAX })
  @Transform(trim)
  @IsString()
  @NoNul()
  @IsNotEmpty()
  @MinLength(SUB_ACCOUNT_REASON_MIN)
  @MaxLength(SUB_ACCOUNT_REASON_MAX)
  reason: string;
}
