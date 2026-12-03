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
 * MQ-02: only a whole order is refunded; there is no partial refund.
 */
export class ApproveRmaDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @NoNul()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    example: '1005.00',
    description:
      'Leave it out. If sent, it must equal the order total: anything else is refused with 400 RMA_PARTIAL_REFUND_NOT_ALLOWED.',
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
