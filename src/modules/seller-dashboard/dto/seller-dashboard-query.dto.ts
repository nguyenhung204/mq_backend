import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export type SellerDashboardSection = 'summary' | 'lowStock';

const VALID_SECTIONS: SellerDashboardSection[] = ['summary', 'lowStock'];

export function parseDashboardSections(
  raw?: string,
): Set<SellerDashboardSection> {
  if (!raw) return new Set(VALID_SECTIONS);
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is SellerDashboardSection =>
      VALID_SECTIONS.includes(s as SellerDashboardSection),
    );
  return parts.length > 0 ? new Set(parts) : new Set(VALID_SECTIONS);
}

export class SellerDashboardQueryDto {
  @ApiPropertyOptional({
    description:
      'Comma-separated sections to include: summary, lowStock. Defaults to all.',
    example: 'summary,lowStock',
  })
  @IsOptional()
  @IsString()
  sections?: string;

  @ApiPropertyOptional({
    description: 'Low-stock threshold (available_stock < threshold)',
    default: 10,
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  lowStockThreshold?: number;
}
