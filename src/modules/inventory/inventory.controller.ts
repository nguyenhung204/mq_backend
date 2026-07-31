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
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateSlipDto } from './dto/create-slip.dto';
import { CreateVariantDto } from './dto/create-variant.dto';
import { CreateWarehouseDto } from './dto/create-warehouse.dto';
import { ListLedgerQueryDto } from './dto/list-ledger-query.dto';
import { ListSlipsQueryDto } from './dto/list-slips-query.dto';
import { ListVariantsQueryDto } from './dto/list-variants-query.dto';
import { InventorySlipService } from './inventory-slip.service';
import { StockLedgerService } from './stock-ledger.service';
import { VariantService } from './variant.service';
import { WarehouseService } from './warehouse.service';

@ApiTags('InventorySlip')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly warehouseService: WarehouseService,
    private readonly variantService: VariantService,
    private readonly slipService: InventorySlipService,
    private readonly ledgerService: StockLedgerService,
  ) {}

  // ─── Warehouses ──────────────────────────────────────────────────────────

  @Post('warehouses')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.ADD_INVENTORY)
  @ApiOperation({ summary: 'Create a warehouse for current seller shop (ADD_INVENTORY)' })
  createWarehouse(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateWarehouseDto,
  ) {
    return this.warehouseService.create(user.id, user.roles, dto);
  }

  @Get('warehouses')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({ summary: 'List warehouses for current seller shop (VIEW_INVENTORY)' })
  listWarehouses(
    @CurrentUser() user: AuthUser,
    @Query('shopId') shopId?: string,
  ) {
    return this.warehouseService.list(user.id, user.roles, shopId);
  }

  // ─── Variants ────────────────────────────────────────────────────────────

  @Post('variants')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.ADD_INVENTORY)
  @ApiOperation({ summary: 'Create a SKU variant for current seller shop (ADD_INVENTORY)' })
  createVariant(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateVariantDto,
  ) {
    return this.variantService.create(user.id, user.roles, dto);
  }

  @Get('variants')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({
    summary: 'List SKU variants for current seller shop (VIEW_INVENTORY)',
  })
  listVariants(
    @CurrentUser() user: AuthUser,
    @Query() query: ListVariantsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.variantService.list(user.id, user.roles, {
      q: query.q,
      productId: query.productId,
      shopId: query.shopId,
      ...pagination,
    });
  }

  // ─── Slips ───────────────────────────────────────────────────────────────

  @Post('slips')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.ADD_INVENTORY)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this create-slip attempt. Retry with the same key+body to replay; new slip → new key.',
  })
  @ApiOperation({
    summary: 'Create inventory slip (PENDING — no stock change yet) (ADD_INVENTORY)',
  })
  createSlip(@CurrentUser() user: AuthUser, @Body() dto: CreateSlipDto) {
    return this.slipService.create(user.id, user.roles, dto);
  }

  @Get('slips')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({ summary: 'List inventory slips for current shop (VIEW_INVENTORY)' })
  listSlips(
    @CurrentUser() user: AuthUser,
    @Query() query: ListSlipsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.slipService.list(user.id, user.roles, {
      status: query.status,
      shopId: query.shopId,
      ...pagination,
    });
  }

  @Get('slips/:slipId')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({ summary: 'Get inventory slip detail (shop-scoped) (VIEW_INVENTORY)' })
  getSlip(
    @CurrentUser() user: AuthUser,
    @Param('slipId', ParseUUIDPipe) slipId: string,
  ) {
    return this.slipService.getById(user.id, user.roles, slipId);
  }

  @Post('slips/:slipId/approve')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.EDIT_INVENTORY)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this approve attempt. Retry with the same key to replay; another slip → new key.',
  })
  @ApiOperation({
    summary: 'Approve PENDING slip — atomic stock update + ledger (EDIT_INVENTORY)',
  })
  approveSlip(
    @CurrentUser() user: AuthUser,
    @Param('slipId', ParseUUIDPipe) slipId: string,
  ) {
    return this.slipService.approve(user.id, user.roles, slipId);
  }

  @Post('slips/:slipId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_INVENTORY)
  @ApiOperation({
    summary: 'Reject PENDING slip — stock unchanged (EDIT_INVENTORY)',
  })
  rejectSlip(
    @CurrentUser() user: AuthUser,
    @Param('slipId', ParseUUIDPipe) slipId: string,
  ) {
    return this.slipService.reject(user.id, user.roles, slipId);
  }

  // ─── Ledger ──────────────────────────────────────────────────────────────

  @Get('ledger')
  @RequirePermissions(Permission.VIEW_INVENTORY)
  @ApiOperation({
    summary: 'Read-only stock ledger for current shop (VIEW_INVENTORY)',
  })
  listLedger(
    @CurrentUser() user: AuthUser,
    @Query() query: ListLedgerQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.ledgerService.list(user.id, user.roles, {
      sku: query.sku,
      from: query.from,
      to: query.to,
      shopId: query.shopId,
      ...pagination,
    });
  }
}
