import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export type AdminDashboardSection = 'queues' | 'snapshot';

export class AdminDashboardQueryDto {
  @ApiPropertyOptional({
    description: 'Comma-separated sections: queues, snapshot (default: both)',
    example: 'queues,snapshot',
  })
  @IsOptional()
  @IsString()
  sections?: string;
}

export function parseDashboardSections(
  raw?: string,
): Set<AdminDashboardSection> {
  if (!raw?.trim()) {
    return new Set<AdminDashboardSection>(['queues', 'snapshot']);
  }
  const allowed = new Set<AdminDashboardSection>(['queues', 'snapshot']);
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is AdminDashboardSection =>
      allowed.has(s as AdminDashboardSection),
    );
  return parsed.length > 0 ? new Set(parsed) : new Set(['queues', 'snapshot']);
}
