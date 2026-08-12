import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { FX_BASE_CURRENCY } from '../../common/constants/currency.constants';
import { FxService } from './fx.service';

@ApiTags('FX')
@Controller('fx')
export class FxController {
  constructor(private readonly fxService: FxService) {}

  @Get('rates')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'Public latest FX rates (TWD base) for storefront display' })
  getRates(@Query('base') base?: string) {
    return this.fxService.getLatestRates(base?.toUpperCase() || FX_BASE_CURRENCY);
  }
}
