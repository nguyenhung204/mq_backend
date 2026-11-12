import {
  BadRequestException,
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
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ApprovalAction, ScopedAdminRoute } from '../../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { PlatformFeePeriodMarksService } from './platform-fee-period-marks.service';

class MarkFeeCollectedDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

class ListFeePeriodsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shopId?: string;

  @ApiPropertyOptional({ description: 'YYYY-MM' })
  @IsOptional()
  @IsString()
  yearMonth?: string;
}

@ApiTags('AdminFinanceFeePeriods')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/finance')
export class AdminPlatformFeePeriodsController {
  constructor(private readonly marks: PlatformFeePeriodMarksService) {}

  @Get('fee-periods')
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ScopedAdminRoute()
  @ApiOperation({ summary: 'List platform fee period marks' })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListFeePeriodsQueryDto,
  ) {
    return this.marks.list(actor, {
      shopId: query.shopId,
      yearMonth: query.yearMonth,
    });
  }

  @Get('shops/:shopId/fee-periods')
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ScopedAdminRoute()
  @ApiOperation({ summary: 'List platform fee period marks for a shop' })
  listByShop(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Query() query: ListFeePeriodsQueryDto,
  ) {
    return this.marks.list(actor, { shopId, yearMonth: query.yearMonth });
  }

  @Post('shops/:shopId/fee-periods/:yearMonth/mark-collected')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PAYOUT_SELLER, Permission.CONFIG_FEE)
  @ApprovalAction()
  @ApiOperation({
    summary:
      'Mark shop platform fee period as collected (reconciliation bookkeeping)',
  })
  markCollected(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Param('yearMonth') yearMonth: string,
    @Body() dto: MarkFeeCollectedDto,
  ) {
    if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
      throw new BadRequestException('yearMonth must be YYYY-MM');
    }
    return this.marks.markCollected(actor, shopId, yearMonth, dto.note);
  }
}
