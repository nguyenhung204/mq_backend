import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MyDividendEstimateQueryDto } from './dto/dividend-settlement.dto';
import { DividendMyEstimateService } from './dividend-my-estimate.service';

/** The account owner reads HIS slots and expected dividend. No route takes a user id: the account comes from the token. Same permission as the wallet. */
@ApiTags('Dividend')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('dividend/my-estimate')
export class DividendMyEstimateController {
  constructor(private readonly estimate: DividendMyEstimateService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'My dividend slots at the end of a quarter and the expected dividend (an estimate until the quarter is locked)' })
  async mine(@CurrentUser() user: AuthUser, @Query() q: MyDividendEstimateQueryDto) {
    return { message: 'OK', data: await this.estimate.mine(user.id, q.quarter) };
  }
}
