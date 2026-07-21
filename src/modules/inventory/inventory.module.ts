import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ShopsModule } from '../shops/shops.module';
import { InventorySlip } from './entities/inventory-slip.entity';
import { StockLedger } from './entities/stock-ledger.entity';
import { Variant } from './entities/variant.entity';
import { Warehouse } from './entities/warehouse.entity';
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
    TypeOrmModule.forFeature([Warehouse, Variant, InventorySlip, StockLedger]),
    ShopsModule,
  ],
  controllers: [],
  providers: [
    WarehouseRepository,
    VariantRepository,
    InventorySlipRepository,
    StockLedgerRepository,
    WarehouseService,
    VariantService,
    InventorySlipService,
    StockLedgerService,
  ],
  exports: [
    WarehouseRepository,
    VariantRepository,
    InventorySlipRepository,
    StockLedgerRepository,
    WarehouseService,
    VariantService,
    InventorySlipService,
    StockLedgerService,
  ],
})
export class InventoryModule {}
