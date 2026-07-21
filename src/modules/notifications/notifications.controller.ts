import { Controller, MessageEvent, Sse, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Observable, filter, map } from 'rxjs';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Sse('stream')
  @ApiOperation({ summary: 'SSE stream for the authenticated user' })
  stream(@CurrentUser() user: AuthUser): Observable<MessageEvent> {
    return this.notificationsService.events$.pipe(
      filter((event) => event.userId === user.id),
      map((event) => ({
        data: event.notification,
      })),
    );
  }
}
