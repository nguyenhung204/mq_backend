import { NoNul } from '../../../common/decorators/no-nul.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * Approve on `/rma/:id/approve` (seller of the shop) and `/admin/rma/:id/approve` (staff).
 * C1-3: the seller may also choose a partial refund; commissions are then reversed in
 * proportion (C1-1), so a smaller amount no longer avoids the reversal.
 */
export class ApproveRmaDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @NoNul()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    example: '250.00',
    description:
      'TWD amount to refund, > 0 and at most what is left of the order total (2 decimals). Omitted = the whole remaining amount (full refund). A smaller amount is a partial refund: the order stays DELIVERED and the order commissions are reversed in proportion.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : value,
  )
  @IsString()
  @NoNul()
  @Matches(/^\d{1,12}(\.\d{1,2})?$/, {
    message: 'refundAmount must be a positive amount with at most 2 decimals',
  })
  refundAmount?: string;
}

export class RejectRmaDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @NoNul()
  @MinLength(3)
  @MaxLength(500)
  note: string;
}

export class MarkRefundedDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @NoNul()
  @MaxLength(500)
  note?: string;
}

export class ReturnShippedDto {
  @ApiProperty({ minLength: 3, maxLength: 120 })
  @IsString()
  @NoNul()
  @MinLength(3)
  @MaxLength(120)
  trackingCode: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @NoNul()
  @MaxLength(120)
  carrier?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @NoNul()
  @MaxLength(500)
  note?: string;
}

export class OpenDisputeDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @NoNul()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class ResolveDisputeDto {
  @ApiProperty({
    enum: ['REFUND_PENDING', 'GOODS_RETURN_PENDING', 'CLOSED'],
    description:
      'REFUND_PENDING = side with buyer. GOODS_RETURN_PENDING = uphold seller reject (seller ships goods back). CLOSED is a legacy alias for GOODS_RETURN_PENDING.',
  })
  @IsIn(['REFUND_PENDING', 'GOODS_RETURN_PENDING', 'CLOSED'])
  decision: 'REFUND_PENDING' | 'GOODS_RETURN_PENDING' | 'CLOSED';

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @NoNul()
  @MaxLength(500)
  note?: string;
}
