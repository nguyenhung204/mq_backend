import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsMoneyString, IsStrictInt } from '../../common/money/money.validators';
import { Permission } from '../../common/constants/permissions';
import { UserStatus } from '../../common/constants/user-status';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MonthlyCommissionJob } from '../commission/monthly-commission.job';
import { QuarterlyGlobalFundJob } from '../commission/quarterly-global-fund.job';
import { CommissionReportService } from '../commission/commission-report.service';
import { CommissionLedgerService } from '../commission/commission-ledger.service';
import {
  previousQuarterPeriodKey,
  previousYearMonthSettlement,
} from '../commission/settlement-time';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { MlmOpsService } from './mlm-ops.service';
import { MlmRankConfigService } from './mlm-rank-config.service';
import { MlmRankPromotionRuleRepository } from './mlm-rank-promotion-rule.repository';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';
import { MlmService } from './mlm.service';

class SetRankDto {
  @ApiProperty({ minimum: 1, maximum: 10 })
  @IsStrictInt({ min: 1, max: 10 })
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
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 4,
    maxValue: '10',
  })
  ratePercent: string | number | null;
}

class ReconcileRanksDto {
  @ApiPropertyOptional({
    description: 'Single user to reconcile. Omit for batch.',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Max users to check in batch mode (default 100).',
    minimum: 1,
    maximum: 5000,
    default: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  limit?: number;
}

class RunMonthlyCommissionDto {
  @ApiPropertyOptional({
    example: '2026-06',
    description:
      'GMT+8 (Asia/Taipei) calendar month `yyyy-mm` to settle (TEAM / LOYALTY). Defaults to previous GMT+8 month. GLOBAL is a separate quarterly job.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'yearMonth must be yyyy-mm',
  })
  yearMonth?: string;
}

class RunQuarterlyGlobalDto {
  @ApiPropertyOptional({
    example: '2026Q2',
    description:
      'GMT+8 calendar quarter `yyyyQn` to settle GLOBAL. Defaults to previous GMT+8 quarter.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}Q[1-4]$/, {
    message: 'periodKey must be yyyyQn (e.g. 2026Q2)',
  })
  periodKey?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Only when the closed quarter has no rank snapshot: capture the CURRENT ranks (marked "captured late" with your name) and pay on them. Default false refuses the run.',
  })
  @IsOptional()
  @IsBoolean()
  acceptCurrentRanks?: boolean;
}

class QuarterlyOverviewQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 16,
    default: 8,
    description: 'How many recent GMT+8 quarters to return',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(16)
  quartersBack?: number;
}

class FlushPendingCommissionsDto {
  @ApiPropertyOptional({
    example: '2026-06',
    description:
      'Optional period filter (yyyy-mm or yyyyQn). When omitted, flushes all PENDING commission rows (batch).',
  })
  @IsOptional()
  @IsString()
  @Matches(/^(\d{4}-(0[1-9]|1[0-2])|\d{4}Q[1-4])$/, {
    message: 'yearMonth must be yyyy-mm or yyyyQn',
  })
  yearMonth?: string;

  @ApiPropertyOptional({ description: 'Max rows to flush this call (1–2000)', default: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2000)
  limit?: number;
}

class CommissionReportQueryDto {
  @ApiPropertyOptional({
    example: '2026-07',
    description: 'GMT+8 calendar month `yyyy-mm`. Defaults to previous GMT+8 month.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'yearMonth must be yyyy-mm' })
  yearMonth?: string;
}

class MonthlyOverviewQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 36,
    default: 12,
    description: 'How many recent GMT+8 months with DELIVERED volume to return',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  monthsBack?: number;
}

export class UpdateRankConfigDto {
  @ApiPropertyOptional({ description: 'Display name of the rank' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({
    description: 'Localized names — e.g. {"vi":"Đại lý","en":"Agency","zh-TW":"代理商"}',
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  nameI18n?: Record<string, string>;

  @ApiPropertyOptional({
    description: 'Team commission percent (0–13)',
    minimum: 0,
    maximum: 13,
  })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 4,
    maxValue: '13',
  })
  teamPercent?: string | number;

  @ApiPropertyOptional({
    description: 'Referral commission percent (0–10)',
    minimum: 0,
    maximum: 10,
  })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 4,
    maxValue: '10',
  })
  referralPercent?: string | number;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Global fund tier (5–10) or null',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsStrictInt({ min: 5, max: 10 })
  globalFundTier?: number | null;

  @ApiPropertyOptional({ description: 'Whether this rank is active' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

class CreateRankConfigDto {
  @ApiProperty({ description: 'Rank number 0–10 (must not exist yet)', minimum: 0, maximum: 10 })
  @IsStrictInt({ min: 0, max: 10 })
  rank: number;

  @ApiProperty({ description: 'Display name (fallback / default)' })
  @IsString()
  name: string;

  @ApiPropertyOptional({
    description: 'Localized names — e.g. {"vi":"Đại lý","en":"Agency","zh-TW":"代理商"}',
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  nameI18n?: Record<string, string>;

  @ApiProperty({ description: 'Team commission percent (0–13)', minimum: 0, maximum: 13 })
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 4,
    maxValue: '13',
  })
  teamPercent: string | number;

  @ApiProperty({ description: 'Referral commission percent (0–10)', minimum: 0, maximum: 10 })
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 4,
    maxValue: '10',
  })
  referralPercent: string | number;

  @ApiPropertyOptional({ nullable: true, description: 'Global fund tier 5–10 or null' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsStrictInt({ min: 5, max: 10 })
  globalFundTier?: number | null;
}

class CreatePromotionRuleDto {
  @ApiProperty({ minimum: 0, maximum: 10 })
  @IsStrictInt({ min: 0, max: 10 })
  fromRank: number;

  @ApiProperty({ minimum: 0, maximum: 10 })
  @IsStrictInt({ min: 0, max: 10 })
  toRank: number;

  @ApiProperty({ enum: ['qualify_orders', 'f1_rank', 'seller_granted'] })
  @IsString()
  mode: 'qualify_orders' | 'f1_rank' | 'seller_granted';

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 10 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsStrictInt({ min: 0, max: 10 })
  requiredF1Rank?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional()
  @IsStrictInt({ min: 0, max: 10_000 })
  count?: number;
}

class UpdatePromotionRuleDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 10 })
  @IsOptional()
  @IsStrictInt({ min: 0, max: 10 })
  fromRank?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10 })
  @IsOptional()
  @IsStrictInt({ min: 0, max: 10 })
  toRank?: number;

  @ApiPropertyOptional({ enum: ['qualify_orders', 'f1_rank', 'seller_granted'] })
  @IsOptional()
  @IsString()
  mode?: 'qualify_orders' | 'f1_rank' | 'seller_granted';

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 10 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsStrictInt({ min: 0, max: 10 })
  requiredF1Rank?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000 })
  @IsOptional()
  @IsStrictInt({ min: 0, max: 10_000 })
  count?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

@ApiTags('AdminMLM')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/mlm')
export class AdminMlmController {
  constructor(
    private readonly ranks: MlmRankConfigService,
    private readonly ops: MlmOpsService,
    private readonly mlm: MlmService,
    private readonly monthlyJob: MonthlyCommissionJob,
    private readonly quarterlyGlobalJob: QuarterlyGlobalFundJob,
    private readonly commissionReport: CommissionReportService,
    private readonly commissionLedger: CommissionLedgerService,
    private readonly promotion: MlmRankPromotionService,
    private readonly ruleRepo: MlmRankPromotionRuleRepository,
    private readonly usersService: UsersService,
    private readonly audit: AuditLogger,
  ) {}

  @Get('ranks')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'List MLM rank configs' })
  async listRanks() {
    const data = await this.ranks.list();
    return { message: 'OK', data };
  }

  @Get('users/:userId/full-tree')
  @RequirePermissions(Permission.VIEW_MLM_TREE)
  @ApiOperation({
    summary: 'Full relationship tree — upline (ancestors) + downline (descendants) of a user',
    description:
      'Returns nodes with negative depth for upline (e.g. -1 = direct parent) ' +
      'and positive depth for downline (1 = F1, 2 = F2). The focus user is at depth 0.',
  })
  async getFullTree(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('maxDepth') maxDepthRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const maxDepth = maxDepthRaw ? Math.min(Math.max(Number(maxDepthRaw), 1), 20) : 20;
    const limit = limitRaw ? Math.min(Math.max(Number(limitRaw), 1), 500) : 500;
    const data = await this.mlm.getFullTree(userId, { maxDepth, limit });
    return { message: 'OK', data };
  }

  @Patch('ranks/:rank')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({
    summary: 'Update rank commission config (team%, referral%, name, active)',
  })
  async updateRankConfig(
    @CurrentUser() actor: AuthUser,
    @Param('rank', ParseIntPipe) rank: number,
    @Body() dto: UpdateRankConfigDto,
  ) {
    const data = await this.ranks.updateRankConfig(actor, rank, dto);
    return { message: 'Rank config updated', data };
  }

  @Post('ranks')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Create a new MLM rank config' })
  async createRankConfig(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateRankConfigDto,
  ) {
    const data = await this.ranks.createRankConfig(actor, dto);

    // Check if any promotion rule leads TO this new rank
    await this.ruleRepo.ensureSeeded();
    const allRules = await this.ruleRepo.listActive();
    const hasIncomingRule = allRules.some((r) => r.toRank === dto.rank);

    return {
      message: 'Rank config created',
      data,
      warning: hasIncomingRule
        ? undefined
        : 'NO_PROMOTION_RULE',
    };
  }

  // ─── Promotion Rules CRUD ────────────────────────────────────────────

  @Get('promotion-rules')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'List all promotion rules (including inactive)' })
  async listPromotionRules() {
    await this.ruleRepo.ensureSeeded();
    const data = await this.ruleRepo.listAll();
    return { message: 'OK', data };
  }

  @Post('promotion-rules')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Create a new promotion rule' })
  async createPromotionRule(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreatePromotionRuleDto,
  ) {
    // Validate: toRank must exist in rank configs
    const ranks = await this.ranks.list();
    const toRankExists = ranks.some((r) => r.rank === dto.toRank);
    if (!toRankExists) {
      throw new BadRequestException({
        error: { code: 'PROMOTION_RULE_RANK_NOT_FOUND', message: `Target rank ${dto.toRank} does not exist` },
      });
    }

    // Validate: fromRank must be 0 or exist in rank configs
    if (dto.fromRank > 0 && !ranks.some((r) => r.rank === dto.fromRank)) {
      throw new BadRequestException({
        error: { code: 'PROMOTION_RULE_RANK_NOT_FOUND', message: `Source rank ${dto.fromRank} does not exist` },
      });
    }

    // Validate: toRank > fromRank
    if (dto.toRank <= dto.fromRank) {
      throw new BadRequestException({
        error: { code: 'PROMOTION_RULE_INVALID_RANK_ORDER', message: 'toRank must be greater than fromRank' },
      });
    }

    // Validate: no duplicate active rule for same fromRank
    const existing = await this.ruleRepo.findByFromRank(dto.fromRank);
    if (existing) {
      throw new BadRequestException({
        error: { code: 'PROMOTION_RULE_DUPLICATE', message: `Active rule already exists for fromRank ${dto.fromRank}` },
      });
    }

    // seller_granted mode: count is always 0, no requiredF1Rank needed
    const count = dto.mode === 'seller_granted' ? 0 : (dto.count ?? 1);
    const requiredF1Rank =
      dto.mode === 'f1_rank' ? (dto.requiredF1Rank ?? null) : null;

    const data = await this.ruleRepo.create({
      fromRank: dto.fromRank,
      toRank: dto.toRank,
      mode: dto.mode,
      requiredF1Rank,
      count,
    });
    this.audit.info({
      action: 'admin.mlm.promotion_rule.create',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'mlm_promotion_rule',
      resourceId: String(data.id),
      meta: { fromRank: data.fromRank, toRank: data.toRank, mode: data.mode, count: data.count },
    });
    return { message: 'Promotion rule created', data };
  }

  @Patch('promotion-rules/:id')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Update a promotion rule' })
  async updatePromotionRule(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePromotionRuleDto,
  ) {
    const rule = await this.ruleRepo.findById(id);
    if (!rule) throw new BadRequestException('Promotion rule not found');

    const effectiveFromRank = dto.fromRank ?? rule.fromRank;
    const effectiveToRank = dto.toRank ?? rule.toRank;

    // Validate ranks exist
    if (dto.toRank != null || dto.fromRank != null) {
      const ranks = await this.ranks.list();
      if (effectiveToRank > 0 && !ranks.some((r) => r.rank === effectiveToRank)) {
        throw new BadRequestException({
          error: { code: 'PROMOTION_RULE_RANK_NOT_FOUND', message: `Rank ${effectiveToRank} does not exist` },
        });
      }
      if (effectiveFromRank > 0 && !ranks.some((r) => r.rank === effectiveFromRank)) {
        throw new BadRequestException({
          error: { code: 'PROMOTION_RULE_RANK_NOT_FOUND', message: `Rank ${effectiveFromRank} does not exist` },
        });
      }
      if (effectiveToRank <= effectiveFromRank) {
        throw new BadRequestException({
          error: { code: 'PROMOTION_RULE_INVALID_RANK_ORDER', message: 'toRank must be greater than fromRank' },
        });
      }
    }

    // Validate: no duplicate if changing fromRank
    if (dto.fromRank != null && dto.fromRank !== rule.fromRank) {
      const conflict = await this.ruleRepo.findByFromRank(dto.fromRank);
      if (conflict && conflict.id !== rule.id) {
        throw new BadRequestException({
          error: { code: 'PROMOTION_RULE_DUPLICATE', message: `Active rule already exists for fromRank ${dto.fromRank}` },
        });
      }
    }

    const data = await this.ruleRepo.update(id, dto);
    if (!data) throw new BadRequestException('Promotion rule not found');
    this.audit.info({
      action: 'admin.mlm.promotion_rule.update',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'mlm_promotion_rule',
      resourceId: String(data.id),
      meta: { fromRank: data.fromRank, toRank: data.toRank, isActive: data.isActive },
    });
    return { message: 'Promotion rule updated', data };
  }

  @Post('promotion-rules/:id/delete')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Delete a promotion rule' })
  async deletePromotionRule(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const deleted = await this.ruleRepo.remove(id);
    if (!deleted) throw new BadRequestException('Promotion rule not found');
    this.audit.info({
      action: 'admin.mlm.promotion_rule.delete',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'mlm_promotion_rule',
      resourceId: String(id),
    });
    return { message: 'Promotion rule deleted' };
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
    summary: 'DEPRECATED — per-user referral % override writes are disabled (REF-002)',
    description:
      'Always returns 410 Gone. Referral % is taken from the rank table only; ' +
      'resolveReferralRate ignores any legacy referralRateOverride column.',
  })
  setReferralRate(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetReferralRateDto,
  ) {
    return this.ops.setReferralRateOverride(
      actor,
      userId,
      dto.ratePercent === null || dto.ratePercent === undefined
        ? null
        : Number(dto.ratePercent),
    );
  }

  @Post('ranks/reconcile')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({
    summary:
      'Reconcile MLM ranks — single user or batch. Promotes anyone who qualifies.',
  })
  async reconcileRanks(
    @CurrentUser() actor: AuthUser,
    @Body() dto: ReconcileRanksDto,
  ) {
    if (dto.userId) {
      // Single-user reconcile
      const user = await this.usersService.findById(dto.userId);
      if (!user || user.status === UserStatus.DELETED) {
        throw new BadRequestException('User not found');
      }

      const fromRank = user.mlmRank;
      let promoted = false;
      let keepTrying = true;
      while (keepTrying) {
        keepTrying = await this.promotion.tryPromote(user.id);
        if (keepTrying) promoted = true;
      }

      const updated = await this.usersService.findById(dto.userId);
      const toRank = updated?.mlmRank ?? fromRank;

      this.audit.info({
        action: 'admin.mlm.ranks.reconcile',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'user',
        resourceId: dto.userId,
        meta: { fromRank, toRank, promoted },
      });

      return {
        message: promoted ? 'User rank promoted' : 'No rank change',
        data: { userId: dto.userId, fromRank, toRank, promoted },
      };
    }

    // Batch reconcile
    const limit = dto.limit ?? 100;
    const candidates = await this.usersService.findActiveUsersForRankReconcile(limit);

    const promotedUsers: Array<{
      userId: string;
      fromRank: number;
      toRank: number;
    }> = [];

    for (const user of candidates) {
      const fromRank = user.mlmRank;
      let promoted = false;
      let keepTrying = true;
      while (keepTrying) {
        keepTrying = await this.promotion.tryPromote(user.id);
        if (keepTrying) promoted = true;
      }
      if (promoted) {
        const updated = await this.usersService.findById(user.id);
        promotedUsers.push({
          userId: user.id,
          fromRank,
          toRank: updated?.mlmRank ?? fromRank,
        });
      }
    }

    this.audit.info({
      action: 'admin.mlm.ranks.reconcile',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'batch',
      meta: { checked: candidates.length, promoted: promotedUsers.length },
    });

    return {
      message: 'Batch reconcile completed',
      data: { checked: candidates.length, promotedUsers },
    };
  }

  @Get('commissions/monthly-overview')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary:
      'Monthly DELIVERED GMV + global fund paid vs company-kept by tier',
    description:
      'Groups DELIVERED subtotals by GMT+8 month. `globalFund.tiers` shows who was paid (rank ≥5/6/7/10) vs company-kept empty tiers. Use `suggestedAction=RUN` months for demo trigger.',
  })
  async monthlyOverview(@Query() query: MonthlyOverviewQueryDto) {
    const data = await this.monthlyJob.listMonthlyOverview(
      query.monthsBack ?? 12,
    );
    return { message: 'OK', data: { months: data } };
  }

  @Get('commissions/quarterly-overview')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary: 'Quarterly recognized GMV + GLOBAL fund paid vs company-kept by tier',
    description:
      'Groups sales_eligible_at subtotals by GMT+8 quarter. Use suggestedAction=RUN quarters to trigger POST run-quarterly.',
  })
  async quarterlyOverview(@Query() query: QuarterlyOverviewQueryDto) {
    const data = await this.quarterlyGlobalJob.listQuarterlyOverview(
      query.quartersBack ?? 8,
    );
    return { message: 'OK', data: { quarters: data } };
  }

  @Get('commissions/loyalty-history/:userId')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary: 'Loyalty reward history for a user — max-order qualify + streak',
    description:
      'Returns up to 36 GMT+8 months of max-single-order qualification (LOY-001), ' +
      'running streak / reset reasons (LOY-002), lastLoyaltyQualifiedMonth, completedCycles, ' +
      'and credited/pending loyalty bonus entries with cycleNumber.',
  })
  async loyaltyHistory(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('monthsBack') monthsBackRaw?: string,
  ) {
    const monthsBack = monthsBackRaw ? Math.min(Math.max(Number(monthsBackRaw), 1), 36) : 13;
    const data = await this.commissionReport.getLoyaltyHistory(userId, monthsBack);
    return { message: 'OK', data };
  }

  @Get('commissions/report')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary: 'Full commission report for a given period — REFERRAL / TEAM / GLOBAL / LOYALTY',
    description:
      'Returns GMV, global fund pool (quarter containing yearMonth), and per-type breakdown (REFERRAL / TEAM / GLOBAL, LOYALTY only when on or paid) ' +
      'with per-user detail rows. yearMonth defaults to the previous GMT+8 month. GLOBAL uses the calendar quarter of that month.',
  })
  async getCommissionReport(@Query() query: CommissionReportQueryDto) {
    const yearMonth = query.yearMonth ?? previousYearMonthSettlement();
    const data = await this.commissionReport.getCommissionReport(yearMonth);
    return { message: 'OK', data };
  }

  @Post('commissions/run-monthly')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.APPROVE_MLM)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID; same key + body replays cached response. Prefer stable key per yearMonth for retries.',
  })
  @ApiOperation({
    summary:
      'Manually run monthly TEAM / LOYALTY settlement (demo + ops)',
    description:
      'Same work as cron `0 2 1 * *` Asia/Taipei (GMT+8). Period boundaries are GMT+8 half-open [monthStart, nextMonthStart). ' +
      'GLOBAL is not included — use POST /admin/mlm/commissions/run-quarterly. ' +
      'DB batch lock (settlement_batches) + ledger idempotency keys; HTTP Idempotency-Key for transport retries.',
  })
  async runMonthly(
    @CurrentUser() actor: AuthUser,
    @Body() dto: RunMonthlyCommissionDto,
  ) {
    const yearMonth = dto.yearMonth ?? previousYearMonthSettlement();
    const result = await this.monthlyJob.runForMonth(yearMonth);
    this.audit.info({
      action: 'admin.mlm.commissions.run_monthly',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'period',
      resourceId: yearMonth,
      meta: result,
    });
    return {
      message: 'Monthly commission job completed',
      data: result,
    };
  }

  @Post('commissions/run-quarterly')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.APPROVE_MLM)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID; same key + body replays cached response. Prefer stable key per periodKey for retries.',
  })
  @ApiOperation({
    summary: 'Manually run quarterly GLOBAL fund settlement',
    description:
      'Same work as cron `0 2 1 1,4,7,10 *` Asia/Taipei. Uses rank snapshot at quarter cutoff (captured at 00:00 Q+1). ' +
      'Percent from Finance config; tiers from Rank config. Credits PTS. Re-runs are idempotent.',
  })
  async runQuarterly(
    @CurrentUser() actor: AuthUser,
    @Body() dto: RunQuarterlyGlobalDto,
  ) {
    const periodKey = dto.periodKey ?? previousQuarterPeriodKey();
    const result = await this.quarterlyGlobalJob.runForQuarter(periodKey, {
      acceptCurrentRanks: dto.acceptCurrentRanks === true,
      actor: { id: actor.id, email: actor.email },
    });
    this.audit.info({
      action: 'admin.mlm.commissions.run_quarterly',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'period',
      resourceId: periodKey,
      meta: { ...result, acceptCurrentRanks: dto.acceptCurrentRanks === true },
    });
    return {
      message: 'Quarterly GLOBAL fund job completed',
      data: result,
    };
  }

  @Get('commissions/pending-summary')
  @RequirePermissions(Permission.APPROVE_MLM)
  @ApiOperation({ summary: 'Held commission rows waiting to be released: hold switch, row count, TWD total' })
  async pendingSummary() {
    const data = await this.commissionLedger.pendingPayoutSummary();
    return { message: 'OK', data };
  }

  @Post('commissions/flush-pending')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_MLM)
  @ApiOperation({
    summary: 'Flush PENDING commission ledgers to CREDITED + wallet',
    description:
      'Requires COMMISSION_PAYOUT_HOLD=false. Idempotent per ledger row. Use after customer sign-off to release held payouts.',
  })
  async flushPending(
    @CurrentUser() actor: AuthUser,
    @Body() dto: FlushPendingCommissionsDto,
  ) {
    const data = await this.commissionLedger.flushPendingCredits({
      periodYearMonth: dto.yearMonth ?? null,
      limit: dto.limit,
    });
    this.audit.info({
      action: 'admin.mlm.commissions.flush_pending',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'period',
      resourceId: dto.yearMonth ?? 'all',
      meta: data,
    });
    return {
      message: 'Flush pending commissions completed',
      data: { yearMonth: dto.yearMonth ?? null, ...data },
    };
  }
}
