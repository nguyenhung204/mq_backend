import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { DividendRatesService } from './dividend-rates.service';
import { DividendReportService } from './dividend-report.service';
import { DividendSlotsService } from './dividend-slots.service';
import {
  CreateDividendRateDto,
  DividendQuarterQueryDto,
  DividendSlotHistoryQueryDto,
  SetDividendSlotsDto,
  TransferDividendSlotsDto,
} from './dto/dividend.dto';

const IDEMPOTENCY_HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description: 'Client UUID for this write. Retry with the same key to replay the result.',
};

/**
 * Dividend (加盟主分紅) admin API (CR 11/11 R2b-e). Preview/report only: nothing
 * here touches wallet, ledger or orders.
 * Reads: VIEW_MLM_COMSN (ACCOUNTANT, ADMIN, SUPER_ADMIN).
 * Writes: slots and transfers = MANAGE_DIVIDEND_SLOTS (ADMIN and SUPER_ADMIN, customer Q4 "admin nhập / chuyển suất"); rates = CONFIG_MLM
 * without @ApprovalAction, so only SUPER_ADMIN (ALL scope). An APPROVE-scope role is refused on a mutating route. BUYER/SELLER get 403.
 */
@ApiTags('AdminDividend')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/dividend')
export class AdminDividendController {
  constructor(
    private readonly rates: DividendRatesService,
    private readonly slots: DividendSlotsService,
    private readonly report: DividendReportService,
  ) {}

  @Get('rates')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'Dividend rate history (default 10% when empty), newest effective date first' })
  async listRates() {
    return { message: 'OK', data: await this.rates.list() };
  }

  @Post('rates')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Add a dividend rate. Needs an effective date (today or later, GMT+8). History is immutable.' })
  async createRate(@CurrentUser() actor: AuthUser, @Body() dto: CreateDividendRateDto) {
    return { message: 'Dividend rate created', data: await this.rates.create(actor, dto) };
  }

  @Get('slots')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'Slots per root account at the end of a quarter, caps, locked flag' })
  async listSlots(@Query() query: DividendQuarterQueryDto) {
    return { message: 'OK', data: await this.slots.holdings(query.quarter) };
  }

  @Get('slots/history')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'Append-only slot change log (who, when, why), newest first' })
  async slotHistory(@Query() query: DividendSlotHistoryQueryDto) {
    return { message: 'OK', data: { items: await this.slots.history(query) } };
  }

  @Post('slots')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.MANAGE_DIVIDEND_SLOTS)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Set the slots of a root account from a quarter on (new version; a locked quarter is rejected)' })
  async setSlots(@CurrentUser() actor: AuthUser, @Body() dto: SetDividendSlotsDto) {
    return { message: 'Slots updated', data: await this.slots.setSlots(actor, dto) };
  }

  @Post('slots/transfer')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.MANAGE_DIVIDEND_SLOTS)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Transfer slots between two root accounts (two linked legs, one transaction)' })
  async transfer(@CurrentUser() actor: AuthUser, @Body() dto: TransferDividendSlotsDto) {
    return { message: 'Slots transferred', data: await this.slots.transfer(actor, dto) };
  }

  @Get('quarters/:quarter/report')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary:
      'READ-ONLY quarter preview/report: by rate interval, by root account, remainder line, locked flag. Writes nothing.',
  })
  async quarterReport(@Param('quarter') quarter: string) {
    return { message: 'OK', data: await this.report.report(quarter) };
  }
}
