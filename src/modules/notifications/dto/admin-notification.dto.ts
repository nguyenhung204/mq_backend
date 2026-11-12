import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  NotificationCategory,
  NotificationTargetType,
  NotificationType,
} from '../../../common/constants/notification-type';
import { UserRole } from '../../../common/constants/user-role';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

const INBOX_CATEGORIES: NotificationCategory[] = [
  'account',
  'shop',
  'product',
  'order',
  'rma',
  'review',
  'promo',
  'wallet',
  'inventory',
  'commission',
  'mlm',
  'system',
];

function toOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return Boolean(value);
}

function toStringArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const arr = Array.isArray(value) ? value : String(value as string).split(',');
  const out = arr.map(String).map((s) => s.trim()).filter(Boolean);
  return out.length ? out : undefined;
}

export class AdminNotificationTargetDto {
  @ApiProperty({ enum: NotificationTargetType })
  @IsEnum(NotificationTargetType)
  type: NotificationTargetType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  value?: string;
}

export class CreateAdminNotificationDto {
  @ApiProperty({ enum: NotificationType })
  @IsEnum(NotificationType)
  type: NotificationType;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body: string;

  @ApiProperty({ type: [AdminNotificationTargetDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AdminNotificationTargetDto)
  targets: AdminNotificationTargetDto[];
}

export class RecipientCountQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  @IsBoolean()
  all?: boolean;

  @ApiPropertyOptional({ enum: UserRole, isArray: true })
  @IsOptional()
  @Transform(({ value }) => toStringArray(value))
  @IsArray()
  @IsEnum(UserRole, { each: true })
  roles?: UserRole[];

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => toStringArray(value))
  @IsArray()
  @IsUUID('4', { each: true })
  userIds?: string[];
}

export class InboxQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: INBOX_CATEGORIES })
  @IsOptional()
  @IsIn(INBOX_CATEGORIES)
  category?: NotificationCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  @IsBoolean()
  unreadOnly?: boolean;
}
