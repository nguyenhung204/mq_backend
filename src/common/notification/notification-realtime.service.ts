import { Injectable, MessageEvent, OnModuleDestroy } from '@nestjs/common';
import { Observable, Subject, map } from 'rxjs';

export interface RealtimeNotificationPayload {
  id: string;
  event: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

@Injectable()
export class NotificationRealtimeService implements OnModuleDestroy {
  private readonly admin$ = new Subject<RealtimeNotificationPayload>();
  private readonly byUser = new Map<string, Subject<RealtimeNotificationPayload>>();

  onModuleDestroy(): void {
    this.admin$.complete();
    for (const s of this.byUser.values()) s.complete();
    this.byUser.clear();
  }

  publishToAdmins(data: RealtimeNotificationPayload): void {
    this.admin$.next(data);
  }

  publishToUser(userId: string, data: RealtimeNotificationPayload): void {
    this.ensureUser(userId).next(data);
  }

  /** SSE stream for ADMIN / SUPER_ADMIN dashboards (broadcast channel). */
  streamAdmins(): Observable<MessageEvent> {
    return this.admin$.pipe(map((data) => ({ data }) as MessageEvent));
  }

  /** SSE stream scoped to one user. */
  streamUser(userId: string): Observable<MessageEvent> {
    return this.ensureUser(userId).pipe(map((data) => ({ data }) as MessageEvent));
  }

  private ensureUser(userId: string): Subject<RealtimeNotificationPayload> {
    let s = this.byUser.get(userId);
    if (!s) {
      s = new Subject<RealtimeNotificationPayload>();
      this.byUser.set(userId, s);
    }
    return s;
  }
}
