import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ShopStatus } from '../../common/constants/shop-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { ShopsRepository } from './shops.repository';

/**
 * When a shop owner is soft-deleted, automatically suspend the shop
 * so customers cannot place new orders on an unmanaged shop.
 */
@Injectable()
export class ShopOwnerDeletedListener {
  constructor(
    private readonly shopsRepository: ShopsRepository,
    private readonly audit: AuditLogger,
  ) {}

  @OnEvent('user.deleted')
  async handle(payload: { userId: string; email: string; actorId: string }) {
    const shop = await this.shopsRepository.findByOwnerId(payload.userId);
    if (!shop) return;

    // Suspend any non-terminal shop — APPROVED and PENDING are both affected.
    // REJECTED shops are already ineligible for new orders, skip them.
    if (shop.status === ShopStatus.REJECTED && shop.isSuspended) return;

    shop.status = ShopStatus.REJECTED;
    shop.isSuspended = true;
    shop.rejectionReason = 'Owner account deleted';
    await this.shopsRepository.save(shop);

    this.audit.info({
      action: 'shop.auto_suspend.owner_deleted',
      outcome: 'success',
      actorId: payload.actorId,
      resourceType: 'shop',
      resourceId: shop.id,
      meta: { ownerId: payload.userId, reason: 'Owner account deleted' },
    });
  }
}
