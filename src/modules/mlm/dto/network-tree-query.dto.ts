import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class NetworkTreeQueryDto {
  @ApiPropertyOptional({ description: 'Admin/ALL scope: view another user tree' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(20)
  maxDepth?: number;

  @ApiPropertyOptional({ maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(500)
  limit?: number;
}
