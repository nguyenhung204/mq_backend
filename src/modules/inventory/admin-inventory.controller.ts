import {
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
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ScopedAdminRoute } from '../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminInventoryService } from './admin-inventory.service';
import { AdminListLedgerQueryDto } from './dto/admin-list-ledger-query.dto';
import { AdminListSlipsQueryDto } from './dto/admin-list-slips-query.dto';

@ApiTags('InventoryAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ScopedAdminRoute()
@Controller('admin/inventory')
export class AdminInventoryController {
  constructor(private readonly adminInventoryService: AdminInventoryService) {}

  @Get('slips')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({
    summary:
      'List inventory slips across shops (ADMIN) — filter by status / shopId',
  })
  listSlips(
    @CurrentUser() actor: AuthUser,
    @Query() query: AdminListSlipsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.adminInventoryService.listSlips(actor, {
      status: query.status,
      shopId: query.shopId,
      ...pagination,
    });
  }

  @Get('ledger')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({
    summary:
      'Read-only stock ledger for a shop (ADMIN) — requires shopId; optional sku/from/to',
  })
  listLedger(
    @CurrentUser() actor: AuthUser,
    @Query() query: AdminListLedgerQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.adminInventoryService.listLedger(actor, {
      shopId: query.shopId,
      sku: query.sku,
      from: query.from,
      to: query.to,
      ...pagination,
    });
  }

  @Get('slips/:slipId')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({ summary: 'Get any inventory slip by ID (ADMIN)' })
  getSlip(
    @CurrentUser() actor: AuthUser,
    @Param('slipId', ParseUUIDPipe) slipId: string,
  ) {
    return this.adminInventoryService.getSlip(actor, slipId);
  }

  @Post('slips/:slipId/approve')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.EDIT_INVENTORY)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this admin approve attempt. Retry with the same key to replay; another slip → new key.',
  })
  @ApiOperation({
    summary:
      'Admin/SuperAdmin approve any PENDING slip — atomic stock + ledger (APPROVE scope)',
  })
  approveSlip(
    @CurrentUser() actor: AuthUser,
    @Param('slipId', ParseUUIDPipe) slipId: string,
  ) {
    return this.adminInventoryService.approveSlip(actor, slipId);
  }

  @Post('slips/:slipId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_INVENTORY)
  @ApiOperation({
    summary: 'Admin/SuperAdmin reject any PENDING slip (APPROVE scope)',
  })
  rejectSlip(
    @CurrentUser() actor: AuthUser,
    @Param('slipId', ParseUUIDPipe) slipId: string,
  ) {
    return this.adminInventoryService.rejectSlip(actor, slipId);
  }
}
