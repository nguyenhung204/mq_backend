import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/entities/product.entity';
import { ShopsModule } from '../shops/shops.module';
import { AdminInventoryController } from './admin-inventory.controller';
import { AdminInventoryService } from './admin-inventory.service';
import { InventorySlipItem } from './entities/inventory-slip-item.entity';
import { InventorySlip } from './entities/inventory-slip.entity';
import { InventoryTransfer } from './entities/inventory-transfer.entity';
import { InventoryTransferItem } from './entities/inventory-transfer-item.entity';
import { StockLedger } from './entities/stock-ledger.entity';
import { Variant } from './entities/variant.entity';
import { Warehouse } from './entities/warehouse.entity';
import { InventoryController } from './inventory.controller';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';
import { InventoryTransferRepository } from './inventory-transfer.repository';
import { InventoryTransferService } from './inventory-transfer.service';
import { StockLedgerRepository } from './stock-ledger.repository';
import { StockLedgerService } from './stock-ledger.service';
import { VariantRepository } from './variant.repository';
import { VariantService } from './variant.service';
import { WarehouseRepository } from './warehouse.repository';
import { WarehouseService } from './warehouse.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Warehouse,
      Variant,
      InventorySlip,
      InventorySlipItem,
      InventoryTransfer,
      InventoryTransferItem,
      StockLedger,
      Product,
    ]),
    ShopsModule,
  ],
  controllers: [InventoryController, AdminInventoryController],
  providers: [
    WarehouseRepository,
    VariantRepository,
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
  exports: [
    WarehouseRepository,
    VariantRepository,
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
