import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional } from 'class-validator';
import { IsMoneyString } from '../../../common/money/money.validators';

export class UpdateProductVariantDto {
  @ApiPropertyOptional({ minimum: 0, description: 'Sell price for this SKU' })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
  })
  sellingPrice?: string | number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  options?: Record<string, string> | null;
}
