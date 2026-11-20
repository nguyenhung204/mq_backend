import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination-query.dto';
import {
  REFUND_NOTE_MAX,
  REFUND_REASON_MIN,
  REFUND_REFERENCE_MAX,
  RefundCaseSource,
  RefundCaseStatus,
} from '../refund-case.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class MarkRefundPaidDto {
  @ApiPropertyOptional({ maxLength: REFUND_NOTE_MAX })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REFUND_NOTE_MAX)
  note?: string;

  @ApiPropertyOptional({
    maxLength: REFUND_REFERENCE_MAX,
    description:
      'Bank transfer reference the seller wrote down (text, not verified)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REFUND_REFERENCE_MAX)
  reference?: string;
}

export class ConfirmRefundDto {
  @ApiPropertyOptional({ maxLength: REFUND_NOTE_MAX })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REFUND_NOTE_MAX)
  note?: string;
}

export class DisputeRefundDto {
  @ApiProperty({
    minLength: REFUND_REASON_MIN,
    maxLength: REFUND_NOTE_MAX,
    description: 'What the buyer observed (e.g. nothing received)',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MinLength(REFUND_REASON_MIN)
  @MaxLength(REFUND_NOTE_MAX)
  note: string;
}

export class OverrideRefundCaseDto {
  @ApiProperty({ enum: RefundCaseStatus })
  @IsEnum(RefundCaseStatus)
  toStatus: RefundCaseStatus;

  @ApiProperty({ minLength: REFUND_REASON_MIN, maxLength: REFUND_NOTE_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MinLength(REFUND_REASON_MIN)
  @MaxLength(REFUND_NOTE_MAX)
  reason: string;
}

/** pg rejects a NUL byte in text (500): refuse it at the edge */
// eslint-disable-next-line no-control-regex
const NO_NUL = /^[^\u0000]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;

/** Filters shared by the tracking list, its summary and the refund-case export. */
export class RefundCaseFilterDto {
  @ApiPropertyOptional({
    description: 'Comma separated statuses',
    example: 'OPEN,BUYER_DISPUTED',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  status?: string;

  @ApiPropertyOptional({ enum: RefundCaseSource })
  @IsOptional()
  @IsEnum(RefundCaseSource)
  source?: RefundCaseSource;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  shopId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  buyerId?: string;

  @ApiPropertyOptional({ description: 'Exact order code' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  @Matches(NO_NUL)
  orderCode?: string;

  @ApiPropertyOptional({
    example: '2026-11-01',
    description: 'Case opened on or after this Asia/Taipei date',
  })
  @IsOptional()
  @Matches(DATE_RE)
  from?: string;

  @ApiPropertyOptional({
    example: '2026-11-30',
    description: 'Case opened on or before this Asia/Taipei date (inclusive)',
  })
  @IsOptional()
  @Matches(DATE_RE)
  to?: string;

  @ApiPropertyOptional({
    example: '100.00',
    description: 'Minimum refund amount (TWD, 2 decimals)',
  })
  @IsOptional()
  @Matches(MONEY_RE)
  minAmount?: string;

  @ApiPropertyOptional({ example: '5000' })
  @IsOptional()
  @Matches(MONEY_RE)
  maxAmount?: string;

  @ApiPropertyOptional({
    description:
      'true = only overdue, false = only not overdue (needs setting refundOverdueDays, else nothing is overdue)',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  overdue?: string;

  @ApiPropertyOptional({ enum: ['partial', 'full'] })
  @IsOptional()
  @IsIn(['partial', 'full'])
  kind?: string;
}

export class ListRefundCasesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  status?: string;
  @ApiPropertyOptional({ enum: RefundCaseSource })
  @IsOptional()
  @IsEnum(RefundCaseSource)
  source?: RefundCaseSource;
  @ApiPropertyOptional() @IsOptional() @IsUUID() shopId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() buyerId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  @Matches(NO_NUL)
  orderCode?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(DATE_RE) from?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(DATE_RE) to?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(MONEY_RE) minAmount?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(MONEY_RE) maxAmount?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['true', 'false'])
  overdue?: string;
  @ApiPropertyOptional({ enum: ['partial', 'full'] })
  @IsOptional()
  @IsIn(['partial', 'full'])
  kind?: string;
}

/** The party's own list: only a status filter. */
export class ListOwnRefundCasesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RefundCaseStatus })
  @IsOptional()
  @IsEnum(RefundCaseStatus)
  status?: RefundCaseStatus;
}
