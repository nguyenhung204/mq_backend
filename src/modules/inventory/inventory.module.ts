import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/entities/product.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { ShopsModule } from '../shops/shops.module';
import { UsersModule } from '../users/users.module';
import { AdminInventoryController } from './admin-inventory.controller';
import { AdminInventoryService } from './admin-inventory.service';
import { InventorySlipItem } from './entities/inventory-slip-item.entity';
import { InventorySlip } from './entities/inventory-slip.entity';
import { InventoryTransfer } from './entities/inventory-transfer.entity';
import { InventoryTransferItem } from './entities/inventory-transfer-item.entity';
import { StockLedger } from './entities/stock-ledger.entity';
import { Variant } from './entities/variant.entity';
import { Warehouse } from './entities/warehouse.entity';
import { WarehouseInventory } from './entities/warehouse-inventory.entity';
import { InventoryController } from './inventory.controller';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';
import { InventoryNotifyService } from './inventory-notify.service';
import { InventoryTransferRepository } from './inventory-transfer.repository';
import { InventoryTransferService } from './inventory-transfer.service';
import { StockLedgerRepository } from './stock-ledger.repository';
import { StockLedgerService } from './stock-ledger.service';
import { VariantRepository } from './variant.repository';
import { VariantService } from './variant.service';
import { WarehouseInventoryRepository } from './warehouse-inventory.repository';
import { WarehouseRepository } from './warehouse.repository';
import { WarehouseService } from './warehouse.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Warehouse,
      Variant,
      WarehouseInventory,
      InventorySlip,
      InventorySlipItem,
      InventoryTransfer,
      InventoryTransferItem,
      StockLedger,
      Product,
    ]),
    ShopsModule,
    NotificationsModule,
    UsersModule,
  ],
  controllers: [InventoryController, AdminInventoryController],
  providers: [
    WarehouseRepository,
    VariantRepository,
    WarehouseInventoryRepository,
    InventorySlipRepository,
    InventorySlipItemRepository,
    InventoryTransferRepository,
    StockLedgerRepository,
    WarehouseService,
    VariantService,
    InventorySlipService,
    InventoryNotifyService,
    InventoryTransferService,
    StockLedgerService,
    AdminInventoryService,
  ],
  exports: [
    WarehouseRepository,
    VariantRepository,
    WarehouseInventoryRepository,
    InventorySlipRepository,
    InventorySlipItemRepository,
    InventoryTransferRepository,
    StockLedgerRepository,
    WarehouseService,
    VariantService,
    InventorySlipService,
    InventoryTransferService,
    StockLedgerService,
    AdminInventoryService,
  ],
})
export class InventoryModule {}
