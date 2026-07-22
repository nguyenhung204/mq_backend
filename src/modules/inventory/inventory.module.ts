import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../products/entities/product.entity';
import { ShopsModule } from '../shops/shops.module';
import { AdminInventoryController } from './admin-inventory.controller';
import { AdminInventoryService } from './admin-inventory.service';
import { InventorySlipItem } from './entities/inventory-slip-item.entity';
import { InventorySlip } from './entities/inventory-slip.entity';
import { StockLedger } from './entities/stock-ledger.entity';
import { Variant } from './entities/variant.entity';
import { Warehouse } from './entities/warehouse.entity';
import { InventoryController } from './inventory.controller';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';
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
    StockLedgerRepository,
    WarehouseService,
    VariantService,
    InventorySlipService,
    StockLedgerService,
    AdminInventoryService,
  ],
  exports: [
    WarehouseRepository,
    VariantRepository,
    InventorySlipRepository,
    InventorySlipItemRepository,
    StockLedgerRepository,
    WarehouseService,
    VariantService,
    InventorySlipService,
    StockLedgerService,
    AdminInventoryService,
  ],
})
export class InventoryModule {}
