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
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ApprovalAction } from '../../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  CreateFinanceConfigDto,
  ListFinanceConfigsQueryDto,
  RejectFinanceConfigDto,
} from '../dto/finance-config.dto';
import { FinanceConfigService } from './finance-config.service';

@ApiTags('AdminFinanceConfig')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/finance/configs')
export class AdminFinanceConfigController {
  constructor(private readonly financeConfigService: FinanceConfigService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.CONFIG_FEE)
  @ApiOperation({
    summary: 'Submit new finance config (PENDING_APPROVAL) — Super Admin',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateFinanceConfigDto) {
    return this.financeConfigService.create(actor, dto);
  }

  @Get()
  @RequirePermissions(Permission.CONFIG_FEE)
  @ApiOperation({ summary: 'List finance configs' })
  list(@Query() query: ListFinanceConfigsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.financeConfigService.list({
      ...pagination,
      status: query.status,
    });
  }

  @Get('active')
  @RequirePermissions(Permission.CONFIG_FEE)
  @ApiOperation({ summary: 'Get currently ACTIVE finance config' })
  getActive() {
    return this.financeConfigService.getActive();
  }

  @Post(':configId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIG_FEE)
  @ApprovalAction()
  @ApiOperation({ summary: 'Accountant/Admin approve → ACTIVE' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('configId', ParseUUIDPipe) configId: string,
  ) {
    return this.financeConfigService.approve(actor, configId);
  }

  @Post(':configId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIG_FEE)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject pending finance config' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('configId', ParseUUIDPipe) configId: string,
    @Body() dto: RejectFinanceConfigDto,
  ) {
    return this.financeConfigService.reject(actor, configId, dto.reason);
  }
}
