import {
  Controller,
  Delete,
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
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminUsersService } from './admin-users.service';
import { AdminListUsersQueryDto } from './dto/admin-list-users-query.dto';

@ApiTags('UsersAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly adminUsersService: AdminUsersService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_USERS)
  @ApiOperation({ summary: 'List customer accounts' })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: AdminListUsersQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.adminUsersService.listUsers({
      actorRoles: actor.roles,
      status: query.status,
      q: query.q,
      includeStaff: query.includeStaff,
      ...pagination,
    });
  }

  @Post(':userId/lock')
  @RequirePermissions(Permission.DELETE_ACCOUNT)
  @ApiOperation({ summary: 'Lock customer account' })
  lock(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminUsersService.lockUser(actor.id, actor.roles, userId);
  }

  @Post(':userId/unlock')
  @RequirePermissions(Permission.DELETE_ACCOUNT)
  @ApiOperation({ summary: 'Unlock customer account' })
  unlock(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminUsersService.unlockUser(actor.id, actor.roles, userId);
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.DELETE_ACCOUNT)
  @ApiOperation({ summary: 'Soft-delete customer account' })
  remove(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.adminUsersService.deleteUser(actor.id, actor.roles, userId);
  }
}
