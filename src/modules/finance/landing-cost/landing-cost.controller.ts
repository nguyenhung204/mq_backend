import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { LandingCostRequestDto } from '../dto/landing-cost.dto';
import { LandingCostService } from './landing-cost.service';

@ApiTags('Finance')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('finance')
export class LandingCostController {
  constructor(private readonly landingCost: LandingCostService) {}

  @Post('landing-cost')
  @RequirePermissions(Permission.CALC_LAND_COST)
  @ApiOperation({
    summary:
      'Calculate landing cost breakdown (base + ship + tax + packaging - promo)',
  })
  calculate(@Body() dto: LandingCostRequestDto) {
    return this.landingCost.calculate(dto);
  }
}
