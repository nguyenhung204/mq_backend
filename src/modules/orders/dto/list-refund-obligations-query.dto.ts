import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { RefundObligationStatus } from '../entities/order-refund-obligation.entity';

export class ListRefundObligationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RefundObligationStatus })
  @IsOptional()
  @IsEnum(RefundObligationStatus)
  status?: RefundObligationStatus;
}
