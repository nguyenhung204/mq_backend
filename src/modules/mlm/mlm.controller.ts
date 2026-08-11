import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { NetworkTreeQueryDto } from './dto/network-tree-query.dto';
import { MlmRankConfigService } from './mlm-rank-config.service';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';
import { MlmService } from './mlm.service';

@ApiTags('MLM')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('mlm')
export class MlmController {
  constructor(
    private readonly mlm: MlmService,
    private readonly rankPromotion: MlmRankPromotionService,
    private readonly ranks: MlmRankConfigService,
  ) {}

  @Get('referral-link')
  @RequirePermissions(Permission.GET_REF_LINK)
  @ApiOperation({ summary: 'Get own referral code and FE link' })
  async referralLink(@CurrentUser() user: AuthUser) {
    const data = await this.mlm.getReferralLink(user.id);
    return { message: 'OK', data };
  }

  @Get('rank-configs')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary: 'List active MLM rank configs (rates + global fund tiers) for sellers',
  })
  async rankConfigs() {
    const all = await this.ranks.list();
    const data = all.filter((r) => r.isActive !== false);
    return { message: 'OK', data };
  }

  @Get('network-tree')
  @RequirePermissions(Permission.VIEW_MLM_TREE)
  @ApiOperation({ summary: 'List downline via MLM closure table' })
  async networkTree(
    @CurrentUser() user: AuthUser,
    @Query() query: NetworkTreeQueryDto,
  ) {
    const data = await this.mlm.getNetworkTree(user, query);
    return { message: 'OK', data };
  }

  @Get('rank-progress')
  @RequirePermissions(Permission.VIEW_MLM_TREE)
  @ApiOperation({
    summary:
      'Current MLM rank and progress toward the next auto-promotion step',
  })
  async rankProgress(@CurrentUser() user: AuthUser) {
    const data = await this.rankPromotion.getProgress(user.id);
    return { message: 'OK', data };
  }
}
