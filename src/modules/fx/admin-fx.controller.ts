import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UpdateFxRatesDto } from './dto/update-fx-rates.dto';
import { FxService } from './fx.service';

@ApiTags('AdminFX')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/fx')
export class AdminFxController {
  constructor(private readonly fxService: FxService) {}

  @Get('rates')
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiOperation({ summary: 'Latest FX rates + short history (Admin / Super Admin)' })
  async getRates() {
    const [latest, history] = await Promise.all([
      this.fxService.getLatestRates(),
      this.fxService.getHistory(30),
    ]);
    return { latest, history };
  }

  @Put('rates')
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiOperation({ summary: 'Update display FX rates (inserts new effective row)' })
  updateRates(@CurrentUser() actor: AuthUser, @Body() dto: UpdateFxRatesDto) {
    return this.fxService.updateRates(actor, dto);
  }
}
