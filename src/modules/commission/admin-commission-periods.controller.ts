import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ApprovalAction } from '../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CommissionLateOrdersService } from './commission-late-orders.service';
import { CommissionPeriodMarksService } from './commission-period-marks.service';

class MarkPeriodPaidDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

class ListCommissionPeriodsQueryDto {
  @ApiPropertyOptional({ description: 'YYYY-MM' })
  @IsOptional()
  @IsString()
  yearMonth?: string;
}

class ListLateOrdersQueryDto {
  @ApiPropertyOptional({ description: 'YYYY-MM or YYYYQn' })
  @IsOptional()
  @IsString()
  @MaxLength(7)
  period?: string;
}

@ApiTags('AdminCommissionPeriods')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/commission/periods')
export class AdminCommissionPeriodsController {
  constructor(
    private readonly marks: CommissionPeriodMarksService,
    private readonly lateOrders: CommissionLateOrdersService,
  ) {}

  @Get()
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'List commission period marks' })
  list(@Query() query: ListCommissionPeriodsQueryDto) {
    return this.marks.list({ yearMonth: query.yearMonth });
  }

  @Get('late-orders')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({
    summary:
      'Orders that became sales-eligible after their commission period was closed (read only)',
  })
  listLateOrders(@Query() query: ListLateOrdersQueryDto) {
    return this.lateOrders.list({ period: query.period });
  }

  @Post(':yearMonth/mark-paid')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_MLM)
  @ApprovalAction()
  @ApiOperation({
    summary: 'Mark commission period as paid (reconciliation bookkeeping)',
  })
  markPaid(
    @CurrentUser() actor: AuthUser,
    @Param('yearMonth') yearMonth: string,
    @Body() dto: MarkPeriodPaidDto,
  ) {
    if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
      throw new BadRequestException('yearMonth must be YYYY-MM');
    }
    return this.marks.markPaid(actor, yearMonth, dto.note);
  }
}
