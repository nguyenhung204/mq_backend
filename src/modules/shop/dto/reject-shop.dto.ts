import { IsString, MaxLength, MinLength } from 'class-validator';
import { graphemeLength } from './shop-apply.dto';

export class RejectShopDto {
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  reason!: string;
}

export function assertRejectionReason(reason: string | undefined | null): string {
  const trimmed = (reason ?? '').trim();
  if (!trimmed) {
    const err = new Error('REASON_REQUIRED');
    (err as Error & { code: string }).code = 'REASON_REQUIRED';
    throw err;
  }
  if (graphemeLength(trimmed) > 150) {
    const err = new Error('REASON_TOO_LONG');
    (err as Error & { code: string }).code = 'REASON_TOO_LONG';
    throw err;
  }
  return trimmed;
}
