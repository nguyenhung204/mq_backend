import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuditOutcome } from '../../../infra/logging/audit-logger';

export class ListAuditLogsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Substring match on action (e.g. admin.shop)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  action?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({
    description: 'Substring match on actor email',
  })
  @IsOptional()
  @IsString()
  @MaxLength(320)
  actorEmail?: string;

  @ApiPropertyOptional({ description: 'Exact match on actor IP' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ip?: string;

  @ApiPropertyOptional({ enum: ['success', 'failure', 'denied'] })
  @IsOptional()
  @IsEnum(['success', 'failure', 'denied'] as const)
  outcome?: AuditOutcome;

  @ApiPropertyOptional({ example: 'product' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  resourceType?: string;

  @ApiPropertyOptional({
    description: 'ISO date — inclusive start (default: retention window)',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @ApiPropertyOptional({
    description: 'ISO date — inclusive end (default: now)',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}
