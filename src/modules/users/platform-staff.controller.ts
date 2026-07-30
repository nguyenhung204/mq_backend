import {
  Body,
  Controller,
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
import {
  CreatePlatformStaffDto,
  ListPlatformStaffQueryDto,
  UpdatePlatformStaffRolesDto,
} from './dto/platform-staff.dto';
import { PlatformStaffService } from './platform-staff.service';

@ApiTags('PlatformStaffAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/platform-staff')
export class PlatformStaffController {
  constructor(private readonly platformStaffService: PlatformStaffService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({
    summary:
      'Create platform ADMIN — Admin creates PENDING; Super Admin activates immediately',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreatePlatformStaffDto) {
    return this.platformStaffService.create(actor.id, actor.roles, dto);
  }

  @Get()
  @RequirePermissions(Permission.MANAGE_STAFF)
  @ApiOperation({ summary: 'List platform ADMIN accounts' })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListPlatformStaffQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.platformStaffService.list(actor.roles, {
      status: query.status,
      q: query.q,
      ...pagination,
    });
  }

  @Patch(':userId/roles')
  @RequirePermissions(Permission.ASSIGN_ROLES)
  @ApiOperation({
    summary:
      'Update platform ADMIN roles — Admin → PENDING; Super Admin applies + force logout',
  })
  updateRoles(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdatePlatformStaffRolesDto,
  ) {
    return this.platformStaffService.updateRoles(
      actor.id,
      actor.roles,
      userId,
      dto,
    );
  }

  @Post(':userId/approve')
  @RequirePermissions(Permission.ASSIGN_ROLES)
  @ApiOperation({ summary: 'Super Admin approve pending platform staff' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.platformStaffService.approve(actor.id, actor.roles, userId);
  }

  @Post(':userId/reject')
  @RequirePermissions(Permission.ASSIGN_ROLES)
  @ApiOperation({ summary: 'Super Admin reject pending platform staff' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.platformStaffService.reject(actor.id, actor.roles, userId);
  }
}
