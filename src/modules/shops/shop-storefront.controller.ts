import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ShopsService } from './shops.service';

@ApiTags('ShopStorefront')
@Controller('shops')
export class ShopStorefrontController {
  constructor(private readonly shopsService: ShopsService) {}

  @Get(':shopId/storefront')
  @ApiOperation({
    summary:
      'Public shop profile for storefront / PDP — APPROVED and not suspended only',
  })
  getStorefront(@Param('shopId', ParseUUIDPipe) shopId: string) {
    return this.shopsService.getStorefront(shopId);
  }

  @Get(':shopId/payment-profile')
  @ApiOperation({
    summary:
      'Public bank transfer profile for checkout (no tax) — APPROVED shops only',
  })
  getPaymentProfile(@Param('shopId', ParseUUIDPipe) shopId: string) {
    return this.shopsService.getPaymentProfile(shopId);
  }
}
