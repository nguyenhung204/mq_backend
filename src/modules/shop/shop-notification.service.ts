import { Injectable, Logger } from '@nestjs/common';
import { NotificationHubService } from '../../common/notification/notification-hub.service';
import { MemoryStore } from '../../infra/memory/memory.store';

@Injectable()
export class ShopNotificationService {
  private readonly logger = new Logger(ShopNotificationService.name);

  constructor(
    private readonly store: MemoryStore,
    private readonly hub: NotificationHubService,
  ) {}

  async notifyAdminNewApplication(shopId: string, shopName: string): Promise<void> {
    this.store.shopNotifyJobs.push({
      type: 'shop.notify.admin.new_application',
      payload: { shopId, shopName },
    });
    this.logger.debug(`admin notified new application shopId=${shopId}`);

    await this.hub.publish({
      event: 'shop.application.submitted',
      audience: 'admin',
      payload: { shopId, shopName },
      title: 'New shop application',
      body: `Shop “${shopName}” is waiting for review.`,
      channels: { mail: true, inApp: true, realtime: true },
    });
  }

  async notifyOwnerApproved(input: {
    ownerId: string;
    email: string;
    shopId: string;
  }): Promise<void> {
    this.store.shopNotifyJobs.push({
      type: 'shop.approved',
      payload: { shopId: input.shopId, to: input.email },
    });
    await this.hub.publish({
      event: 'shop.approved',
      audience: 'user',
      userId: input.ownerId,
      payload: { shopId: input.shopId, to: input.email },
      title: 'Shop approved',
      body: 'Your shop application was approved. You can start selling.',
      channels: { mail: true, inApp: true, realtime: true },
    });
  }

  async notifyOwnerRejected(input: {
    ownerId: string;
    email: string;
    shopId: string;
    reason: string;
  }): Promise<void> {
    this.store.shopNotifyJobs.push({
      type: 'shop.rejected',
      payload: { shopId: input.shopId, to: input.email, reason: input.reason },
    });
    await this.hub.publish({
      event: 'shop.rejected',
      audience: 'user',
      userId: input.ownerId,
      payload: { shopId: input.shopId, reason: input.reason },
      title: 'Shop rejected',
      body: `Your shop application was rejected. Reason: ${input.reason}`,
      channels: { mail: true, inApp: true, realtime: true },
    });
  }

  async notifyOwnerViolation(input: {
    ownerId: string;
    email: string;
    shopId: string;
    reason: string;
  }): Promise<void> {
    this.store.shopNotifyJobs.push({
      type: 'shop.violation',
      payload: { shopId: input.shopId, to: input.email, reason: input.reason },
    });
    await this.hub.publish({
      event: 'shop.violation_locked',
      audience: 'user',
      userId: input.ownerId,
      payload: { shopId: input.shopId, reason: input.reason },
      title: 'Shop locked for violation',
      body: `Your shop was locked. Reason: ${input.reason}. Please contact an administrator.`,
      channels: { mail: true, inApp: true, realtime: true },
    });
  }

  async enqueuePendingDigest(ticketIds: string[]): Promise<void> {
    this.store.shopNotifyJobs.push({
      type: 'shop.pending-reminder',
      payload: { ticketIds, count: ticketIds.length },
    });
  }

  listJobs() {
    return [...this.store.shopNotifyJobs];
  }
}
