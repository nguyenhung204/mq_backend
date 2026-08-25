import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { AdminNotificationsService } from './admin-notifications.service';
import {
  CreateAdminNotificationDto,
  RecipientCountQueryDto,
} from './dto/admin-notification.dto';

@ApiTags('NotificationsAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/notifications')
export class AdminNotificationsController {
  constructor(private readonly admin: AdminNotificationsService) {}

  @Get('catalog')
  @RequirePermissions(Permission.SEND_NOTIFICATION)
  @ApiOperation({ summary: 'Read-only notification type catalog' })
  catalog() {
    return this.admin.catalog();
  }

  @Get('recipient-count')
  @RequirePermissions(Permission.SEND_NOTIFICATION)
  @ApiOperation({ summary: 'Estimate recipients for ROLE / ALL / USER targets' })
  recipientCount(@Query() query: RecipientCountQueryDto) {
    return this.admin.recipientCount({
      all: query.all,
      roles: query.roles,
      userIds: query.userIds,
    });
  }

  @Get()
  @RequirePermissions(Permission.SEND_NOTIFICATION)
  @ApiOperation({ summary: 'List admin-composed notifications' })
  list(@Query() query: { page?: number; pageSize?: number }) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.admin.listSent(pagination);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.SEND_NOTIFICATION)
  @ApiOperation({ summary: 'Compose and send an in-app notification' })
  create(
    @CurrentUser() actor: AuthUser,
    @Body() body: CreateAdminNotificationDto,
  ) {
    return this.admin.create(actor, {
      type: body.type,
      title: body.title,
      body: body.body,
      targets: body.targets,
    });
  }
}
