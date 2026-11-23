import {
  Controller,
  Get,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Readable } from 'stream';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { parseRefundCaseFilter } from '../orders/refund-cases/refund-case-query';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import type { RefundCaseFilter } from '../orders/refund-cases/refund-case-query';
import {
  AccountingExportService,
  ExportPlan,
  parseRange,
} from './accounting-export.service';
import {
  CommissionExportDto,
  DividendSettlementsExportDto,
  RefundCaseExportFilterDto,
  WalletExportDto,
} from './accounting-export.dto';
import { RegionsService } from '../regions/regions.service';

/** summaries hold a snapshot too: tighter than the global 100/min, looser than a download */
const SUMMARY_LIMIT = { default: { limit: 20, ttl: 60_000 } };
const LIMIT = { default: { limit: 10, ttl: 60_000 } };

/**
 * C2-4: accounting exports (ACCOUNTANT, ADMIN, SUPER_ADMIN: EXPORT_ACCOUNTING). Every CSV is UTF-8 with
 * BOM, RFC 4180, formula-injection safe, ends with TOTAL lines, is audited and capped
 * (422 EXPORT_TOO_MANY_ROWS). Each export has a /summary twin returning the same counts and totals as JSON.
 */
@ApiTags('AdminAccountingExport')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(Permission.EXPORT_ACCOUNTING)
@Controller('admin/accounting-export')
export class AccountingExportController {
  constructor(
    private readonly exports: AccountingExportService,
    private readonly regions: RegionsService,
    private readonly users: UsersService,
  ) {}

  /**
   * N1: staff attached to a shop (users.shop_id) export only that shop's refund cases (the tracking list is already
   * confined the same way); platform staff and ADMIN/SUPER_ADMIN keep the whole platform. A shopId in the query is
   * overwritten, never trusted.
   */
  private async confineRefundFilter(user: AuthUser, filter: RefundCaseFilter): Promise<RefundCaseFilter> {
    const bound = await this.users.resolveStaffBoundShopId(user.id, user.roles);
    if (bound) filter.shopId = bound;
    return filter;
  }

  /** C3a: a region filter must name a known region (a typo must not look like an empty month). */
  private async checkRegion(region?: string) {
    if (region) await this.regions.assertKnown(region);
  }

  private async send(plan: ExportPlan, user: AuthUser, res: Response) {
    // opening = slot, snapshot, row cap, totals and the first page: every failure is an ordinary error response
    const { filename, chunks, dispose } = await this.exports.open(plan, user);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    const stream = Readable.from(chunks, { objectMode: false });
    stream.on('close', () => void dispose()); // client gone before the end: free the snapshot connection
    // the response ending, failing or being aborted frees the lease too, whatever happened to the stream (dispose is idempotent)
    res.once('close', () => void dispose());
    res.once('error', () => void dispose());
    return new StreamableFile(stream);
  }

  @Get('refund-cases')
  @Throttle(LIMIT)
  @ApiOperation({
    summary:
      'CSV: refund cases with their full event history flattened (same filters as the tracking list)',
  })
  async refundCases(
    @CurrentUser() user: AuthUser,
    @Query() q: RefundCaseExportFilterDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.checkRegion(q.region);
    const filter = await this.confineRefundFilter(user, parseRefundCaseFilter(q, { requireRange: true }));
    return this.exports.refundCasesPlan(filter).then((p) => this.send(p, user, res));
  }

  @Get('refund-cases/summary')
  @Throttle(SUMMARY_LIMIT)
  @ApiOperation({
    summary:
      'Row count and totals of the refund-case export for the same filters',
  })
  async refundCasesSummary(@CurrentUser() user: AuthUser, @Query() q: RefundCaseExportFilterDto) {
    await this.checkRegion(q.region);
    const filter = await this.confineRefundFilter(user, parseRefundCaseFilter(q, { requireRange: true }));
    return {
      message: 'OK',
      data: await this.exports.summary(await this.exports.refundCasesPlan(filter)),
    };
  }

  @Get('commission-ledger')
  @Throttle(LIMIT)
  @ApiOperation({
    summary:
      'CSV: commission ledger movements (credits, reversals, pending, voids) created in a date range',
  })
  async commission(
    @CurrentUser() user: AuthUser,
    @Query() q: CommissionExportDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.checkRegion(q.region);
    return this.send(
      this.exports.commissionLedgerPlan(parseRange(q.from, q.to), q),
      user,
      res,
    );
  }

  @Get('commission-ledger/summary')
  @Throttle(SUMMARY_LIMIT)
  @ApiOperation({
    summary:
      'Row count and totals per movement type (and the wallet net) for the same range',
  })
  async commissionSummary(@Query() q: CommissionExportDto) {
    await this.checkRegion(q.region);
    return {
      message: 'OK',
      data: await this.exports.summary(
        this.exports.commissionLedgerPlan(parseRange(q.from, q.to), q),
      ),
    };
  }

  @Get('wallet-transactions')
  @Throttle(LIMIT)
  @ApiOperation({
    summary: 'CSV: wallet transactions (points) created in a date range',
  })
  async wallet(
    @CurrentUser() user: AuthUser,
    @Query() q: WalletExportDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.checkRegion(q.region);
    return this.send(
      this.exports.walletTransactionsPlan(parseRange(q.from, q.to), q),
      user,
      res,
    );
  }

  @Get('wallet-transactions/summary')
  @Throttle(SUMMARY_LIMIT)
  @ApiOperation({
    summary: 'Row count and totals per direction and reason for the same range',
  })
  async walletSummary(@Query() q: WalletExportDto) {
    await this.checkRegion(q.region);
    return {
      message: 'OK',
      data: await this.exports.summary(
        this.exports.walletTransactionsPlan(parseRange(q.from, q.to), q),
      ),
    };
  }

  @Get('dividend-settlements')
  @Throttle(LIMIT)
  @ApiOperation({
    summary:
      'CSV: dividend settlement lines (quarter, account, slots, TWD amount, points, wallet transaction, status) with TOTAL lines per status, the pool and the remainder; ?quarter= narrows it',
  })
  async dividendSettlements(
    @CurrentUser() user: AuthUser,
    @Query() q: DividendSettlementsExportDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.send(this.exports.dividendSettlementsPlan(q), user, res);
  }

  @Get('dividend-settlements/summary')
  @Throttle(SUMMARY_LIMIT)
  @ApiOperation({ summary: 'Row count and totals per status, the pool and the remainder for the same filter' })
  async dividendSettlementsSummary(@Query() q: DividendSettlementsExportDto) {
    return { message: 'OK', data: await this.exports.summary(this.exports.dividendSettlementsPlan(q)) };
  }
}
