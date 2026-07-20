import {
  Controller,
  Get,
  HttpCode,
  MessageEvent,
  NotFoundException,
  Param,
  Patch,
  Query,
  Req,
  Sse,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { NotificationHubService } from './notification-hub.service';
import { NotificationRealtimeService } from './notification-realtime.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationController {
  constructor(
    private readonly hub: NotificationHubService,
    private readonly realtime: NotificationRealtimeService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List in-app notifications for current user' })
  async list(
    @Req() req: { user: { sub: string } },
    @Query('unreadOnly') unreadOnly?: string,
    @Query('limit') limit?: string,
  ) {
    const items = await this.hub.listForUser(req.user.sub, {
      unreadOnly: unreadOnly === '1' || unreadOnly === 'true',
      limit: limit ? Number(limit) : 50,
    });
    return {
      items: items.map((n) => ({
        id: n.id,
        event: n.event,
        title: n.title,
        body: n.body,
        payload: n.payload,
        readAt: n.readAt,
        createdAt: n.createdAt,
      })),
    };
  }

  @Patch('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all notifications as read' })
  async markAll(@Req() req: { user: { sub: string } }) {
    const count = await this.hub.markAllRead(req.user.sub);
    return { count };
  }

  @Patch(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one notification as read' })
  async markRead(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    const ok = await this.hub.markRead(req.user.sub, id);
    if (!ok) {
      throw new NotFoundException({
        code: 'NOTIFICATION_NOT_FOUND',
        message: 'Notification not found',
      });
    }
    return { id, read: true };
  }

  @Sse('stream')
  @ApiOperation({
    summary: 'SSE realtime stream for current user (Admin + shop owner)',
  })
  stream(@Req() req: { user: { sub: string } }): Observable<MessageEvent> {
    return this.realtime.streamUser(req.user.sub);
  }
}
