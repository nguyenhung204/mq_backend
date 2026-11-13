import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { WASH_TRADING_RULES, WashTradingRule } from './wash-trading-flag.entity';
import { WashTradingFlagService } from './wash-trading-flag.service';

export class ListWashTradingFlagsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: WASH_TRADING_RULES })
  @IsOptional()
  @IsIn(WASH_TRADING_RULES)
  rule?: WashTradingRule;
}

@ApiTags('AdminWashTrading')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/wash-trading-flags')
export class AdminWashTradingController {
  constructor(private readonly flags: WashTradingFlagService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_AUDIT_LOG)
  @ApiOperation({
    summary: 'List wash-trading flags (review signal only; blocks nothing)',
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListWashTradingFlagsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.flags.list(user, { ...pagination, rule: query.rule });
  }
}
