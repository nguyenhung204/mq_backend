import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ApproveRmaDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RejectRmaDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note: string;
}

export class MarkRefundedDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReturnShippedDto {
  @ApiProperty({ minLength: 3, maxLength: 120 })
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  trackingCode: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  carrier?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class OpenDisputeDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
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
  @MaxLength(500)
  note?: string;
}
