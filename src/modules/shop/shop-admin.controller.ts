import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/guards/jwt-auth.guard';
import { RejectShopDto } from './dto/reject-shop.dto';
import { ShopService } from './shop.service';

@ApiTags('ShopsAdmin')
@ApiBearerAuth()
@Controller('admin/shops')
export class ShopAdminController {
  constructor(private readonly shops: ShopService) {}

  @Get()
  @RequirePermissions('shops:approve')
  @ApiOperation({ summary: 'List shops (admin)' })
  list(
    @Query('status') status?: 'PENDING' | 'APPROVED' | 'REJECTED',
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    return this.shops.listAdmin(status, Number(page) || 1, Number(pageSize) || 20);
  }

  @Get(':shopId')
  @RequirePermissions('shops:approve')
  @ApiOperation({ summary: 'Get shop detail' })
  get(@Param('shopId') shopId: string) {
    return this.shops.getAdmin(shopId);
  }

  @Post(':shopId/approve')
  @RequirePermissions('shops:approve')
  @ApiOperation({ summary: 'Approve PENDING shop and grant SELLER' })
  approve(@Req() req: { user: { sub: string } }, @Param('shopId') shopId: string) {
    return this.shops.approve(req.user.sub, shopId);
  }

  @Post(':shopId/reject')
  @RequirePermissions('shops:reject')
  @ApiOperation({ summary: 'Reject PENDING shop with reason' })
  reject(
    @Req() req: { user: { sub: string } },
    @Param('shopId') shopId: string,
    @Body() dto: RejectShopDto,
  ) {
    return this.shops.reject(req.user.sub, shopId, dto.reason);
  }

  @Post(':shopId/violation-lock')
  @RequirePermissions('shops:violation')
  @ApiOperation({ summary: 'Lock APPROVED shop for violation' })
  violation(
    @Req() req: { user: { sub: string } },
    @Param('shopId') shopId: string,
    @Body() body: { reason?: string },
  ) {
    return this.shops.violationLock(req.user.sub, shopId, body?.reason);
  }
}
