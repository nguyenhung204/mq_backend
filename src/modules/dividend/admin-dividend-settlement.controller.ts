import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { SettlementItemsQueryDto } from './dto/dividend-settlement.dto';
import { DividendSettlementQueryService } from './dividend-settlement-query.service';
import { DividendSettlementService } from './dividend-settlement.service';

/**
 * C5 admin API of the automatic dividend credit. Reads: VIEW_MLM_COMSN (ACCOUNTANT, ADMIN, SUPER_ADMIN). The run route:
 * CONFIG_MLM without an approval marker, so SUPER_ADMIN only. The static `settlements` path never collides with the
 * dividend report routes.
 */
@ApiTags('AdminDividendSettlements')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/dividend/settlements')
export class AdminDividendSettlementController {
  constructor(
    private readonly queries: DividendSettlementQueryService,
    private readonly settlements: DividendSettlementService,
  ) {}

  @Get()
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'Dividend settlements, newest quarter first (snapshot totals, status, item counts), paginated. meta.autoCredit = {enabled, fromQuarter, fromQuarterCode, armed}: the switch and the first quarter the automatic credit may settle' })
  async list(@Query() q: PaginationQueryDto) {
    const r = await this.queries.list(normalizePagination(q.page, q.pageSize));
    // extra keys must live INSIDE meta: the interceptor flattens {items, meta}
    return { message: 'OK', data: r.items, meta: { ...r.meta, autoCredit: await this.settlements.autoCreditState() } };
  }

  @Get(':quarter')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'One settlement (frozen snapshot, fx rate, peg, counts) and its items, paginated, optional status filter. 404 DIVIDEND_SETTLEMENT_NOT_FOUND' })
  async detail(@Param('quarter') quarter: string, @Query() q: SettlementItemsQueryDto) {
    const r = await this.queries.detail(quarter, normalizePagination(q.page, q.pageSize), q.status);
    return { message: 'OK', data: { settlement: r.settlement, items: r.items }, meta: r.meta };
  }

  @Post(':quarter/run')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Client UUID for this write. Retry with the same key to replay the result.' })
  @ApiOperation({
    summary:
      'Settle a LOCKED quarter now (snapshot once, credit every account in its own transaction; a rerun continues what is missing). Runs synchronously. 409 DIVIDEND_AUTO_CREDIT_DISABLED while the switch is off, DIVIDEND_QUARTER_NOT_LOCKED, DIVIDEND_SETTLEMENT_FAILED.',
  })
  async run(@CurrentUser() actor: AuthUser, @Param('quarter') quarter: string) {
    return { message: 'Dividend settlement run', data: await this.settlements.runQuarterStrict(quarter, actor) };
  }
}
