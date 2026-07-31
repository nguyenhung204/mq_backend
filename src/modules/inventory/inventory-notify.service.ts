import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';

@Injectable()
export class InventoryNotifyService {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
  ) {}

  /**
   * Notify warehouse staff + seller that a new slip is pending approval.
   */
  async notifySlipPending(opts: {
    shopId: string;
    slipCode: string;
    slipId: string;
    type: string;
    createdByUserId: string;
  }): Promise<void> {
    const recipients = await this.resolveInventoryApprovers(opts.shopId);
    // Exclude the creator (they already know)
    const targets = recipients.filter((id) => id !== opts.createdByUserId);
    if (targets.length === 0) return;

    const typeLabel = opts.type === 'IN' ? 'nhập' : opts.type === 'ADJUST_IN' ? 'điều chỉnh tăng' : 'điều chỉnh giảm';
    await Promise.all(
      targets.map((userId) =>
        this.notifications.create({
          userId,
          title: `Phiếu ${typeLabel} chờ duyệt`,
          body: `Phiếu ${opts.slipCode} (${opts.type}) đang chờ duyệt.`,
          type: NotificationType.INVENTORY_SLIP_PENDING,
          meta: { slipId: opts.slipId, code: opts.slipCode },
        }),
      ),
    );
  }

  /**
   * Notify the slip creator that their slip was approved.
   */
  async notifySlipApproved(opts: {
    slipCode: string;
    slipId: string;
    createdByUserId: string;
  }): Promise<void> {
    await this.notifications.create({
      userId: opts.createdByUserId,
      title: 'Phiếu kho đã duyệt',
      body: `Phiếu ${opts.slipCode} đã được duyệt — tồn kho đã cập nhật.`,
      type: NotificationType.INVENTORY_SLIP_APPROVED,
      meta: { slipId: opts.slipId, code: opts.slipCode },
    });
  }

  /**
   * Notify the slip creator that their slip was rejected.
   */
  async notifySlipRejected(opts: {
    slipCode: string;
    slipId: string;
    createdByUserId: string;
  }): Promise<void> {
    await this.notifications.create({
      userId: opts.createdByUserId,
      title: 'Phiếu kho bị từ chối',
      body: `Phiếu ${opts.slipCode} đã bị từ chối — tồn kho không thay đổi.`,
      type: NotificationType.INVENTORY_SLIP_REJECTED,
      meta: { slipId: opts.slipId, code: opts.slipCode },
    });
  }

  /**
   * Notify approvers that a new transfer is pending.
   */
  async notifyTransferPending(opts: {
    shopId: string;
    transferCode: string;
    transferId: string;
    createdByUserId: string;
  }): Promise<void> {
    const recipients = await this.resolveInventoryApprovers(opts.shopId);
    const targets = recipients.filter((id) => id !== opts.createdByUserId);
    if (targets.length === 0) return;

    await Promise.all(
      targets.map((userId) =>
        this.notifications.create({
          userId,
          title: 'Chuyển kho chờ duyệt',
          body: `Phiếu chuyển kho ${opts.transferCode} đang chờ duyệt xuất hàng.`,
          type: NotificationType.INVENTORY_TRANSFER_PENDING,
          meta: { transferId: opts.transferId, code: opts.transferCode },
        }),
      ),
    );
  }

  /**
   * Notify creator + destination warehouse staff that transfer is approved (in transit).
   */
  async notifyTransferApproved(opts: {
    shopId: string;
    transferCode: string;
    transferId: string;
    createdByUserId: string;
  }): Promise<void> {
    // Notify creator
    await this.notifications.create({
      userId: opts.createdByUserId,
      title: 'Chuyển kho đã duyệt',
      body: `Phiếu ${opts.transferCode} đã duyệt — hàng đang vận chuyển.`,
      type: NotificationType.INVENTORY_TRANSFER_APPROVED,
      meta: { transferId: opts.transferId, code: opts.transferCode },
    });

    // Notify warehouse staff to prepare receive
    const staffIds = await this.resolveWarehouseStaff(opts.shopId);
    const targets = staffIds.filter((id) => id !== opts.createdByUserId);
    await Promise.all(
      targets.map((userId) =>
        this.notifications.create({
          userId,
          title: 'Hàng đang trên đường',
          body: `Phiếu chuyển kho ${opts.transferCode} đã xuất — chuẩn bị nhận hàng.`,
          type: NotificationType.INVENTORY_TRANSFER_APPROVED,
          meta: { transferId: opts.transferId, code: opts.transferCode },
        }),
      ),
    );
  }

  /**
   * Notify creator + approver that transfer was received.
   */
  async notifyTransferReceived(opts: {
    transferCode: string;
    transferId: string;
    createdByUserId: string;
    approvedByUserId: string | null;
    receivedByUserId: string;
  }): Promise<void> {
    const targets = new Set<string>();
    targets.add(opts.createdByUserId);
    if (opts.approvedByUserId) targets.add(opts.approvedByUserId);
    // Exclude the person who received (they already know)
    targets.delete(opts.receivedByUserId);

    await Promise.all(
      [...targets].map((userId) =>
        this.notifications.create({
          userId,
          title: 'Kho nhận đã xác nhận',
          body: `Phiếu chuyển kho ${opts.transferCode} đã nhận hàng thành công.`,
          type: NotificationType.INVENTORY_TRANSFER_RECEIVED,
          meta: { transferId: opts.transferId, code: opts.transferCode },
        }),
      ),
    );
  }

  /**
   * Resolve user IDs who can approve inventory (WAREHOUSE staff + shop seller).
   */
  private async resolveInventoryApprovers(shopId: string): Promise<string[]> {
    const [warehouseStaff, sellers] = await Promise.all([
      this.users.findActiveByShopAndRole(shopId, UserRole.WAREHOUSE),
      this.users.findActiveByShopAndRole(shopId, UserRole.SELLER),
    ]);
    return [...warehouseStaff, ...sellers].map((u) => u.id);
  }

  private async resolveWarehouseStaff(shopId: string): Promise<string[]> {
    const staff = await this.users.findActiveByShopAndRole(
      shopId,
      UserRole.WAREHOUSE,
    );
    return staff.map((u) => u.id);
  }
}
