import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Observable, filter, map } from 'rxjs';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { InboxQueryDto } from './dto/admin-notification.dto';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'List notifications for the authenticated user (paginated)',
  })
  list(@CurrentUser() user: AuthUser, @Query() query: InboxQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.notificationsService.listForUser(inboxUser(user), pagination, {
      category: query.category,
      unreadOnly: query.unreadOnly,
    });
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all notifications as read' })
  markAllRead(@CurrentUser() user: AuthUser) {
    return this.notificationsService.markAllRead(inboxUser(user));
  }

  @Post(':notificationId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one notification as read' })
  markRead(
    @CurrentUser() user: AuthUser,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
  ) {
    return this.notificationsService.markRead(inboxUser(user), notificationId);
  }

  @Delete(':notificationId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Hide a notification for the current user only' })
  hide(
    @CurrentUser() user: AuthUser,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
  ) {
    return this.notificationsService.hide(inboxUser(user), notificationId);
  }

  @Sse('stream')
  @ApiOperation({
    summary:
      'SSE stream for live notifications (does not replay history — use GET /notifications)',
  })
  stream(@CurrentUser() user: AuthUser): Observable<MessageEvent> {
    const current = inboxUser(user);
    return this.notificationsService.events$.pipe(
      filter((event) => {
        if (event.skipUserId && event.skipUserId === current.id) return false;
        return this.notificationsService.matchesUser(current, event.targets);
      }),
      map((event) => ({
        data: event.notification,
      })),
    );
  }
}

function inboxUser(user: AuthUser) {
  return {
    id: user.id,
    roles: user.roles,
    shopId: user.shopId ?? null,
  };
}
