/**
 * One-shot TypeORM synchronize for local/dev schema updates.
 * Usage: TYPEORM_SYNC=true pnpm db:sync
 *
 * Creates/updates tables from entities (audit_logs, backups, dsar_requests,
 * users.pending_roles, etc.) then exits. Prefer explicit SQL in production.
 */
import 'dotenv/config';
import { DataSource } from 'typeorm';
import { AuditLog } from '../infra/logging/audit-log.entity';
import { Backup } from '../modules/backups/entities/backup.entity';
import { InventorySlipItem } from '../modules/inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from '../modules/inventory/entities/inventory-slip.entity';
import { InventoryTransfer } from '../modules/inventory/entities/inventory-transfer.entity';
import { InventoryTransferItem } from '../modules/inventory/entities/inventory-transfer-item.entity';
import { StockLedger } from '../modules/inventory/entities/stock-ledger.entity';
import { Variant } from '../modules/inventory/entities/variant.entity';
import { Warehouse } from '../modules/inventory/entities/warehouse.entity';
import { WarehouseInventory } from '../modules/inventory/entities/warehouse-inventory.entity';
import { OrderItem } from '../modules/orders/entities/order-item.entity';
import { CommissionBaseOrder } from '../modules/commission/entities/commission-base-order.entity';
import { OrderPaidAtHistory } from '../modules/orders/entities/order-paid-at-history.entity';
import { OrderStatusHistory } from '../modules/orders/entities/order-status-history.entity';
import { Order } from '../modules/orders/entities/order.entity';
import { OrderProofFile } from '../modules/orders/entities/order-proof-file.entity';
import { OrderRefundObligation } from '../modules/orders/entities/order-refund-obligation.entity';
import { Region } from '../modules/regions/entities/region.entity';
import { SubAccountInvite } from '../modules/sub-accounts/entities/sub-account-invite.entity';
import { RefundCase } from '../modules/orders/refund-cases/entities/refund-case.entity';
import { RefundCaseEvent } from '../modules/orders/refund-cases/entities/refund-case-event.entity';
import { SystemSettingHistory } from '../modules/settings/entities/system-setting-history.entity';
import { SystemSetting } from '../modules/settings/entities/system-setting.entity';
import { DividendRate } from '../modules/dividend/entities/dividend-rate.entity';
import { DividendSlotEntry } from '../modules/dividend/entities/dividend-slot-entry.entity';
import { DividendSettlement } from '../modules/dividend/entities/dividend-settlement.entity';
import { DividendSettlementItem } from '../modules/dividend/entities/dividend-settlement-item.entity';
import { dividendSettlementsAfterSync } from './dividend-settlement-sync-guard';
import { WashTradingFlag } from '../modules/orders/wash-trading/wash-trading-flag.entity';
import { OrderFulfillmentComplaint } from '../modules/orders/entities/order-fulfillment-complaint.entity';
import { RmaRequest } from '../modules/orders/entities/rma-request.entity';
import { SellerSettlement } from '../modules/orders/entities/seller-settlement.entity';
import { SellerPayout } from '../modules/finance/entities/seller-payout.entity';
import { SellerPayoutItem } from '../modules/finance/entities/seller-payout-item.entity';
import { FinanceConfig } from '../modules/finance/entities/finance-config.entity';
import { FxRate } from '../modules/fx/entities/fx-rate.entity';
import { PayoutRequest } from '../modules/wallet/entities/payout-request.entity';
import { WalletTransaction } from '../modules/wallet/entities/wallet-transaction.entity';
import { Category } from '../modules/products/entities/category.entity';
import { Product } from '../modules/products/entities/product.entity';
import { ProductReview } from '../modules/reviews/entities/product-review.entity';
import { ProductReviewReply } from '../modules/reviews/entities/product-review-reply.entity';
import { RbacPermissionOverride } from '../modules/rbac-admin/entities/rbac-permission-override.entity';
import { Shop } from '../modules/shops/entities/shop.entity';
import { DsarRequest } from '../modules/users/entities/dsar-request.entity';
import { User } from '../modules/users/entities/user.entity';
import { Notification } from '../modules/notifications/entities/notification.entity';
import { NotificationTarget } from '../modules/notifications/entities/notification-target.entity';
import { NotificationUser } from '../modules/notifications/entities/notification-user.entity';
import { CommissionLedger } from '../modules/commission/entities/commission-ledger.entity';
import { CommissionPeriodMark } from '../modules/commission/entities/commission-period-mark.entity';
import { MonthlyVolumeSnapshot } from '../modules/commission/entities/monthly-volume-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from '../modules/commission/entities/settlement-batch.entity';
import { QuarterlyFxLock } from '../modules/commission/entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from '../modules/commission/entities/quarterly-rank-snapshot.entity';
import { MlmClosure } from '../modules/mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from '../modules/mlm/entities/mlm-rank-config.entity';
import { Wallet } from '../modules/wallet/entities/wallet.entity';
import { PlatformFeePeriodMark } from '../modules/finance/entities/platform-fee-period-mark.entity';


async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  if (process.env.TYPEORM_SYNC !== 'true') {
    throw new Error(
      'Refusing to sync: set TYPEORM_SYNC=true (dev only). Example: TYPEORM_SYNC=true pnpm db:sync',
    );
  }

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [
      User,
      Notification,
      NotificationTarget,
      NotificationUser,
    CommissionLedger,
    CommissionPeriodMark,
    MonthlyVolumeSnapshot,
    SettlementBatch,
    GlobalFundSettlement,
    QuarterlyRankSnapshot,
    QuarterlyFxLock,
    MlmClosure,
    MlmRankConfig,
    Wallet,
    WalletTransaction,
      Shop,
      Product,
      Category,
      Warehouse,
      Variant,
      WarehouseInventory,
      InventorySlip,
      InventorySlipItem,
      InventoryTransfer,
      InventoryTransferItem,
      StockLedger,
      Order,
      OrderProofFile,
      OrderRefundObligation,
      RefundCase,
      Region,
      RefundCaseEvent,
      WashTradingFlag,
      SubAccountInvite,
      SystemSetting,
      SystemSettingHistory,
      DividendRate,
      DividendSlotEntry,
      DividendSettlement,
      DividendSettlementItem,
      OrderItem,
      OrderStatusHistory,
      OrderPaidAtHistory,
      CommissionBaseOrder,
      OrderFulfillmentComplaint,
      RmaRequest,
      SellerSettlement,
      SellerPayout,
      SellerPayoutItem,
      FinanceConfig,
      FxRate,
      PlatformFeePeriodMark,
      PayoutRequest,
      AuditLog,
      Backup,
      DsarRequest,
      ProductReview,
      ProductReviewReply,
      RbacPermissionOverride,
    ],
    synchronize: true,
    logging: ['error', 'warn', 'schema'],
  });

  await dataSource.initialize();
  await dividendSettlementsAfterSync(dataSource); // C5: the sync drops the CHECKs, the partial index and the guard triggers
  console.log('Schema synchronized successfully.');

  const checks = await dataSource.query(`
    SELECT
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'audit_logs') AS audit_logs,
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'backups') AS backups,
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'dsar_requests') AS dsar_requests,
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'product_reviews') AS product_reviews,
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'rbac_permission_overrides') AS rbac_permission_overrides,
      (SELECT COUNT(*) FROM information_schema.columns
         WHERE table_name = 'users' AND column_name = 'pending_roles') AS pending_roles
  `);
  console.log('Verified:', checks[0]);

  await dataSource.destroy();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
