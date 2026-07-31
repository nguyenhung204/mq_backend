import { Injectable } from '@nestjs/common';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  ShopNotEligibleException,
  WarehouseCodeTakenException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { ShopsService } from '../shops/shops.service';
import { Warehouse } from './entities/warehouse.entity';
import { WarehouseInventoryRepository } from './warehouse-inventory.repository';
import { WarehouseRepository } from './warehouse.repository';

export interface CreateWarehouseInput {
  code: string;
  address?: string | null;
  countryCode?: string;
}

export interface ListWarehouseStockInput extends PaginationInput {
  q?: string;
}

@Injectable()
export class WarehouseService {
  constructor(
    private readonly warehouseRepo: WarehouseRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly shopsService: ShopsService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateWarehouseInput & { shopId?: string },
  ) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      input.shopId,
    );

    const existing = await this.warehouseRepo.findByShopAndCode(
      shop.id,
      input.code,
    );
    if (existing) throw new WarehouseCodeTakenException();

    const warehouse = await this.warehouseRepo.insert({
      shopId: shop.id,
      code: input.code,
      address: input.address ?? null,
      countryCode: input.countryCode,
    });

    this.audit.info({
      action: 'inventory.warehouse.create',
      outcome: 'success',
      actorId,
      resourceType: 'warehouse',
      resourceId: warehouse.id,
      meta: { shopId: shop.id, code: warehouse.code },
    });

    return {
      message: 'Warehouse created successfully',
      data: this.toView(warehouse),
    };
  }

  async list(actorId: string, actorRoles: UserRole[], shopId?: string) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      shopId,
    );
    const warehouses = await this.warehouseRepo.findAllByShop(shop.id);
    return {
      message: 'Warehouses retrieved successfully',
      data: warehouses.map((w) => this.toView(w)),
    };
  }

  async listStock(
    actorId: string,
    actorRoles: UserRole[],
    warehouseId: string,
    input: ListWarehouseStockInput & { shopId?: string },
  ) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      input.shopId,
    );

    // Verify warehouse belongs to shop
    const warehouse = await this.warehouseRepo.findById(warehouseId);
    if (!warehouse || warehouse.shopId !== shop.id) {
      throw new WarehouseNotFoundException();
    }

    const result = await this.warehouseInvRepo.listByWarehouse({
      warehouseId,
      q: input.q,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Warehouse stock retrieved successfully',
      data: toPaginatedData(
        result.items,
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  toView(w: Warehouse) {
    return {
      id: w.id,
      shopId: w.shopId,
      code: w.code,
      address: w.address,
      countryCode: w.countryCode,
      warehouseType: w.warehouseType,
      createdAt: w.createdAt,
    };
  }

  private async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    const allowed =
      this.rbac.can(actorRoles, Permission.ADD_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.VIEW_INVENTORY);
    if (!allowed) throw new ShopNotEligibleException('No inventory access');

    return this.shopsService.resolveShopForInventoryActor(actorId);
  }
}
