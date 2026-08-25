import { Injectable, Logger } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import { NotificationCenter } from '../notifications/notification-center.service';

@Injectable()
export class InventoryNotifyService {
  private readonly logger = new Logger(InventoryNotifyService.name);

  constructor(private readonly center: NotificationCenter) {}

  async notifySlipPending(opts: {
    shopId: string;
    slipCode: string;
    slipId: string;
    type: string;
    createdByUserId: string;
  }): Promise<void> {
    const typeLabel =
      opts.type === 'IN'
        ? 'nhập'
        : opts.type === 'ADJUST_IN'
          ? 'điều chỉnh tăng'
          : 'điều chỉnh giảm';
    try {
      await this.center.dispatch({
        type: NotificationType.INVENTORY_SLIP_PENDING,
        meta: { slipId: opts.slipId, code: opts.slipCode, shopId: opts.shopId },
        context: {
          shopId: opts.shopId,
          skipUserId: opts.createdByUserId,
          title: `Phiếu ${typeLabel} chờ duyệt`,
          body: `Phiếu ${opts.slipCode} (${opts.type}) đang chờ duyệt.`,
        },
      });
    } catch (err) {
      this.logger.warn({ err }, 'notifySlipPending failed');
    }
  }

  async notifySlipApproved(opts: {
    slipCode: string;
    slipId: string;
    createdByUserId: string;
  }): Promise<void> {
    await this.center.dispatch({
      type: NotificationType.INVENTORY_SLIP_APPROVED,
      meta: { slipId: opts.slipId, code: opts.slipCode },
      context: {
        createdByUserId: opts.createdByUserId,
        title: 'Phiếu kho đã duyệt',
        body: `Phiếu ${opts.slipCode} đã được duyệt — tồn kho đã cập nhật.`,
      },
    });
  }

  async notifySlipRejected(opts: {
    slipCode: string;
    slipId: string;
    createdByUserId: string;
  }): Promise<void> {
    await this.center.dispatch({
      type: NotificationType.INVENTORY_SLIP_REJECTED,
      meta: { slipId: opts.slipId, code: opts.slipCode },
      context: {
        createdByUserId: opts.createdByUserId,
        title: 'Phiếu kho bị từ chối',
        body: `Phiếu ${opts.slipCode} đã bị từ chối — tồn kho không thay đổi.`,
      },
    });
  }

  async notifyTransferPending(opts: {
    shopId: string;
    transferCode: string;
    transferId: string;
    createdByUserId: string;
  }): Promise<void> {
    await this.center.dispatch({
      type: NotificationType.INVENTORY_TRANSFER_PENDING,
      meta: { transferId: opts.transferId, code: opts.transferCode, shopId: opts.shopId },
      context: {
        shopId: opts.shopId,
        skipUserId: opts.createdByUserId,
        title: 'Chuyển kho chờ duyệt',
        body: `Phiếu chuyển kho ${opts.transferCode} đang chờ duyệt xuất hàng.`,
      },
    });
  }

  async notifyTransferApproved(opts: {
    shopId: string;
    transferCode: string;
    transferId: string;
    createdByUserId: string;
  }): Promise<void> {
    await this.center.dispatch({
      type: NotificationType.INVENTORY_TRANSFER_APPROVED,
      meta: { transferId: opts.transferId, code: opts.transferCode, shopId: opts.shopId },
      context: {
        shopId: opts.shopId,
        createdByUserId: opts.createdByUserId,
        title: 'Chuyển kho đã duyệt',
        body: `Phiếu ${opts.transferCode} đã duyệt — hàng đang vận chuyển.`,
      },
    });
  }

  async notifyTransferReceived(opts: {
    transferCode: string;
    transferId: string;
    createdByUserId: string;
    approvedByUserId: string | null;
    receivedByUserId: string;
  }): Promise<void> {
    await this.center.dispatch({
      type: NotificationType.INVENTORY_TRANSFER_RECEIVED,
      meta: { transferId: opts.transferId, code: opts.transferCode },
      context: {
        createdByUserId: opts.createdByUserId,
        approvedByUserId: opts.approvedByUserId ?? undefined,
        skipUserId: opts.receivedByUserId,
        title: 'Kho nhận đã xác nhận',
        body: `Phiếu chuyển kho ${opts.transferCode} đã nhận hàng thành công.`,
      },
    });
  }
}
