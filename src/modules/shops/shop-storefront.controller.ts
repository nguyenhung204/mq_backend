import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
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
  @UseGuards(JwtAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({
    summary:
      'Bank transfer profile for checkout (no tax) — authenticated buyers; APPROVED shops only',
  })
  getPaymentProfile(@Param('shopId', ParseUUIDPipe) shopId: string) {
    return this.shopsService.getPaymentProfile(shopId);
  }
}
