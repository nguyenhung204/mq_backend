import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MyDividendCreditsQueryDto } from './dto/dividend-settlement.dto';
import { DividendSettlementQueryService } from './dividend-settlement-query.service';

/**
 * C5: the account owner reads the dividend lines of his OWN account. No route takes a user id: the account comes from the
 * token, and a line id that is not mine answers 404 exactly like one that does not exist (IDOR). Same permission as the wallet.
 */
@ApiTags('Dividend')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('dividend/credits')
export class DividendCreditsController {
  constructor(private readonly queries: DividendSettlementQueryService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'My dividend lines (quarter, TWD amount, points, status, wallet transaction), newest first, paginated; optional ?quarter=' })
  async mine(@CurrentUser() user: AuthUser, @Query() q: MyDividendCreditsQueryDto) {
    return { message: 'OK', data: await this.queries.myCredits(user.id, normalizePagination(q.page, q.pageSize), q.quarter) };
  }

  @Get(':id')
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'One of my dividend lines. 404 DIVIDEND_CREDIT_NOT_FOUND for any id that is not mine' })
  async one(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return { message: 'OK', data: await this.queries.myCredit(user.id, id) };
  }
}
