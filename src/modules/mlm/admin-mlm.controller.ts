import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MonthlyCommissionJob } from '../commission/monthly-commission.job';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MlmOpsService } from './mlm-ops.service';
import { MlmRankConfigService } from './mlm-rank-config.service';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';

function previousYearMonth(d = new Date()): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
}

class SetRankDto {
  @ApiProperty({ minimum: 0, maximum: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  rank: number;
}

class SetReferrerDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'New referrer userId, or null to clear',
  })
  @Allow()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUUID()
  referrerId: string | null;
}

class SetReferralRateDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Percent 0–10, or null to clear override',
  })
  @Allow()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(10)
  ratePercent: number | null;
}

class RunMonthlyCommissionDto {
  @ApiPropertyOptional({
    example: '2026-06',
    description:
      'UTC calendar month `yyyy-mm` to settle (TEAM / LOYALTY / GLOBAL). Defaults to previous UTC month.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'yearMonth must be yyyy-mm',
  })
  yearMonth?: string;
}

class MonthlyOverviewQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 36,
    default: 12,
    description: 'How many recent UTC months with DELIVERED volume to return',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  monthsBack?: number;
}

class ReconcileRanksDto {
  @ApiPropertyOptional({
    description: 'Reconcile a single user; omit to run a batch',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 500,
    default: 100,
    description: 'Batch size when userId is omitted',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

@ApiTags('AdminMLM')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/mlm')
export class AdminMlmController {
  constructor(
    private readonly ranks: MlmRankConfigService,
    private readonly ops: MlmOpsService,
    private readonly monthlyJob: MonthlyCommissionJob,
    private readonly promotion: MlmRankPromotionService,
    private readonly audit: AuditLogger,
  ) {}

  @Get('ranks')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'List MLM rank configs' })
  async listRanks() {
    const data = await this.ranks.list();
    return { message: 'OK', data };
  }

  @Patch('users/:userId/rank')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Manually set user MLM rank (MVP)' })
  async setRank(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetRankDto,
  ) {
    const data = await this.ranks.setUserRank(userId, dto.rank, actor);
    return { message: 'Rank updated', data };
  }

  @Patch('users/:userId/referrer')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Change user referrer and rebuild MLM closure' })
  setReferrer(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetReferrerDto,
  ) {
    return this.ops.setReferrer(actor, userId, dto.referrerId ?? null);
  }

  @Patch('users/:userId/referral-rate')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({
    summary: 'Set per-user referral % override (0–10), null clears',
  })
  setReferralRate(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetReferralRateDto,
  ) {
    return this.ops.setReferralRateOverride(
      actor,
      userId,
      dto.ratePercent ?? null,
    );
  }

  @Post('ranks/reconcile')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({
    summary:
      'Wake Rank Engine: promote eligible users (self + upline cascade)',
    description:
      'Use when ranks are stuck after seed/admin edits. Pass userId for one user, or omit for a batch (default limit 100).',
  })
  async reconcileRanks(
    @CurrentUser() actor: AuthUser,
    @Body() dto: ReconcileRanksDto,
  ) {
    if (dto.userId) {
      const data = await this.promotion.reconcileUser(dto.userId);
      this.audit.info({
        action: 'mlm.rank.reconcile',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'user',
        resourceId: dto.userId,
        meta: data,
      });
      return { message: 'Rank reconcile completed', data };
    }

    const data = await this.promotion.reconcileBatch({
      limit: dto.limit ?? 100,
    });
    this.audit.info({
      action: 'mlm.rank.reconcile',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'mlm_rank',
      meta: {
        checked: data.checked,
        promotedCount: data.promotedUsers.length,
        promotedUsers: data.promotedUsers,
      },
    });
    return { message: 'Rank reconcile batch completed', data };
  }

  @Get('commissions/monthly-overview')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({
    summary:
      'Monthly DELIVERED GMV + global fund paid vs company-kept by tier',
    description:
      'Groups DELIVERED subtotals by UTC month. `globalFund.tiers` shows who was paid (rank ≥5/6/7/10) vs company-kept empty tiers. Use `suggestedAction=RUN` months for demo trigger.',
  })
  async monthlyOverview(@Query() query: MonthlyOverviewQueryDto) {
    const data = await this.monthlyJob.listMonthlyOverview(
      query.monthsBack ?? 12,
    );
    return { message: 'OK', data: { months: data } };
  }

  @Post('commissions/run-monthly')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({
    summary:
      'Manually run monthly TEAM / LOYALTY / GLOBAL settlement (demo + ops)',
    description:
      'Same work as cron `0 2 1 * *` UTC. Idempotent per ledger key — safe to re-run the same yearMonth.',
  })
  async runMonthly(
    @CurrentUser() actor: AuthUser,
    @Body() dto: RunMonthlyCommissionDto,
  ) {
    const yearMonth = dto.yearMonth ?? previousYearMonth();
    await this.monthlyJob.runForMonth(yearMonth);
    this.audit.info({
      action: 'admin.mlm.commissions.run_monthly',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'period',
      resourceId: yearMonth,
    });
    return {
      message: 'Monthly commission job completed',
      data: { yearMonth },
    };
  }
}
