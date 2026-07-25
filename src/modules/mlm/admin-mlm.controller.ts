import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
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
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MlmOpsService } from './mlm-ops.service';
import { MlmRankConfigService } from './mlm-rank-config.service';

class SetRankDto {
  @ApiProperty({ minimum: 1, maximum: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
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

@ApiTags('AdminMLM')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/mlm')
export class AdminMlmController {
  constructor(
    private readonly ranks: MlmRankConfigService,
    private readonly ops: MlmOpsService,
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
}
