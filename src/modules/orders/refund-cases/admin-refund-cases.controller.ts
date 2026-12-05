import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Idempotent } from '../../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  ListRefundCasesQueryDto,
  OverrideRefundCaseDto,
  RefundCaseFilterDto,
} from './dto/refund-case.dto';
import { parseRefundCaseFilter } from './refund-case-query';
import { RefundCasesService } from './refund-cases.service';

/**
 * C2-3: staff tracking of refund cases. Read: ADMIN, SUPER_ADMIN, ACCOUNTANT, CS (VIEW_REFUND_CASES).
 * Override: ADMIN and SUPER_ADMIN only (OVERRIDE_REFUND_CASE, reason required).
 * Static paths are declared before ':id'.
 */
@ApiTags('AdminRefundCases')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/refund-cases')
export class AdminRefundCasesController {
  constructor(private readonly cases: RefundCasesService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_REFUND_CASES)
  @ApiOperation({
    summary:
      'Refund tracking list: status, shop, buyer, date range, amount range, overdue, partial/full',
  })
  list(@CurrentUser() user: AuthUser, @Query() q: ListRefundCasesQueryDto) {
    return this.cases.listAdmin(
      parseRefundCaseFilter(q),
      normalizePagination(q.page, q.pageSize),
      user.roles,
      user.id,
    );
  }

  @Get('summary')
  @RequirePermissions(Permission.VIEW_REFUND_CASES)
  @ApiOperation({
    summary:
      'Counters (open / awaiting buyer / disputed / closed / overdue) and amounts per currency for the same filters',
  })
  summary(@CurrentUser() user: AuthUser, @Query() q: RefundCaseFilterDto) {
    return this.cases.summary(parseRefundCaseFilter(q), user.roles, user.id);
  }

  @Get('shops')
  @RequirePermissions(Permission.VIEW_REFUND_CASES)
  @ApiOperation({
    summary: 'Shop picker of the refund filters: shops that have refund cases, searched by name (max 20)',
  })
  shops(@CurrentUser() user: AuthUser, @Query('q') q?: string) {
    return this.cases.listCaseShops(typeof q === 'string' ? q : '', user.roles, user.id);
  }

  @Get(':id')
  @RequirePermissions(Permission.VIEW_REFUND_CASES)
  @ApiOperation({ summary: 'Refund case detail with the full event history' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cases.getAdmin(id, user.roles, user.id);
  }

  @Post(':id/override')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.OVERRIDE_REFUND_CASE)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'ADMIN / SUPER_ADMIN: force the case to any other status on behalf of buyer or seller (reason required, recorded as an ADMIN_OVERRIDE event and audited). RMA cases complete through the RMA workflow.',
  })
  override(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OverrideRefundCaseDto,
  ) {
    return this.cases.override(user, id, dto);
  }
}
