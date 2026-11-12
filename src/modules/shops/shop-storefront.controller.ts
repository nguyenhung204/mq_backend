import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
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
      'Bank transfer profile (no tax) — shop owner, platform staff, or a buyer with a non-final order at the shop; APPROVED shops only',
  })
  getPaymentProfile(
    @CurrentUser() user: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
  ) {
    return this.shopsService.getPaymentProfile(shopId, user);
  }
}
