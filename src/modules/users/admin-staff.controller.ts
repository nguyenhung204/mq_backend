import {
  Body,
  Controller,
  Delete,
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
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminStaffService } from './admin-staff.service';
import {
  CreateStaffDto,
  ListStaffQueryDto,
  UpdateStaffRolesDto,
} from './dto/admin-staff.dto';

@ApiTags('StaffAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly adminStaffService: AdminStaffService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({
    summary:
      'Create shop staff (WAREHOUSE/CS/ACCOUNTANT) with shopId + temp password',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateStaffDto) {
    return this.adminStaffService.createStaff(actor.id, actor.roles, dto);
  }

  @Get()
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({
    summary:
      'List assignable users: BUYER (no SELLER) + WAREHOUSE/CS/ACCOUNTANT staff',
  })
  list(@CurrentUser() actor: AuthUser, @Query() query: ListStaffQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.adminStaffService.listStaff(actor.roles, {
      shopId: query.shopId,
      role: query.role,
      q: query.q,
      ...pagination,
    });
  }

  @Patch(':userId/roles')
  @RequirePermissions(Permission.ASSIGN_ROLES)
  @ApiOperation({ summary: 'Assign / update shop staff roles + optional shopId' })
  updateRoles(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateStaffRolesDto,
  ) {
    return this.adminStaffService.updateRoles(actor.id, actor.roles, userId, dto);
  }

  @Post(':userId/approve')
  @RequirePermissions(Permission.ASSIGN_ROLES)
  @ApiOperation({
    summary: 'Super Admin approve pending shop staff roles (force logout)',
  })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminStaffService.approveStaff(actor.id, actor.roles, userId);
  }

  @Post(':userId/reject')
  @RequirePermissions(Permission.ASSIGN_ROLES)
  @ApiOperation({
    summary: 'Super Admin reject pending shop staff roles',
  })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminStaffService.rejectStaff(actor.id, actor.roles, userId);
  }

  @Post(':userId/lock')
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({ summary: 'Lock shop staff account' })
  lock(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminStaffService.lockStaff(actor.id, actor.roles, userId);
  }

  @Post(':userId/unlock')
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({ summary: 'Unlock shop staff account' })
  unlock(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminStaffService.unlockStaff(actor.id, actor.roles, userId);
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({ summary: 'Soft-delete shop staff account' })
  remove(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminStaffService.deleteStaff(actor.id, actor.roles, userId);
  }
}
