import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { CommissionType } from '../../common/constants/commission.constants';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { CommissionLedgerService } from '../commission/commission-ledger.service';
import { SettingsService } from '../settings/settings.service';

class ListCommissionsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @ApiPropertyOptional({ enum: CommissionType })
  @IsOptional()
  @IsEnum(CommissionType)
  type?: CommissionType;
}

@ApiTags('MLM')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('mlm')
export class MlmCommissionsController {
  constructor(
    private readonly commissions: CommissionLedgerService,
    private readonly users: UsersService,
    private readonly settings: SettingsService,
  ) {}

  @Get('commissions')
  @RequirePermissions(Permission.VIEW_MLM_COMSN)
  @ApiOperation({ summary: 'List own commission ledger entries' })
  async list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListCommissionsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    const data = await this.commissions.listForUser(user.id, {
      ...pagination,
      type: query.type,
    });
    const me = await this.users.findByIdOrFail(user.id);
    return {
      message: 'OK',
      data: {
        ...data,
        // MQ-08: the member screens show the 12-month bonus only while it is on
        loyaltyBonusEnabled: await this.settings.get<boolean>('loyaltyBonusEnabled'),
        items: data.items.map((i) => ({
          ...i,
          beneficiaryName: me.fullName,
          beneficiaryEmail: me.email,
          // M2: points credited to the wallet (payoutAmount is TWD). null when
          // the row carries no points meta (e.g. legacy rows).
          points: typeof i.meta?.points === 'number' ? i.meta.points : null,
        })),
      },
    };
  }
}
