import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ShopsModule } from '../shops/shops.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { InventorySlip } from './entities/inventory-slip.entity';
import { StockLedger } from './entities/stock-ledger.entity';
import { Variant } from './entities/variant.entity';
import { Warehouse } from './entities/warehouse.entity';
import { InventorySlipRepository } from './inventory-slip.repository';
import { StockLedgerRepository } from './stock-ledger.repository';
import { VariantRepository } from './variant.repository';
import { WarehouseRepository } from './warehouse.repository';

@Module({
  imports: [
    TypeOrmModule.forFeature([Warehouse, Variant, InventorySlip, StockLedger]),
    ShopsModule,
    NotificationsModule,
  ],
  controllers: [],
  providers: [
    WarehouseRepository,
    VariantRepository,
    InventorySlipRepository,
    StockLedgerRepository,
  ],
  exports: [
    WarehouseRepository,
    VariantRepository,
    InventorySlipRepository,
    StockLedgerRepository,
  ],
})
export class InventoryModule {}
