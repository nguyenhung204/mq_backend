import { Injectable } from '@nestjs/common';
import { Permission } from '../../common/constants/permissions';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ShopNotEligibleException,
  WarehouseCodeTakenException,
} from '../../common/errors/domain.exceptions';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { ShopsRepository } from '../shops/shops.repository';
import { Warehouse } from './entities/warehouse.entity';
import { WarehouseRepository } from './warehouse.repository';

export interface CreateWarehouseInput {
  code: string;
  address?: string | null;
}

@Injectable()
export class WarehouseService {
  constructor(
    private readonly warehouseRepo: WarehouseRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateWarehouseInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    const existing = await this.warehouseRepo.findByShopAndCode(
      shop.id,
      input.code,
    );
    if (existing) throw new WarehouseCodeTakenException();

    const warehouse = await this.warehouseRepo.insert({
      shopId: shop.id,
      code: input.code,
      address: input.address ?? null,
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

  async list(actorId: string, actorRoles: UserRole[]) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const warehouses = await this.warehouseRepo.findAllByShop(shop.id);
    return {
      message: 'Warehouses retrieved successfully',
      data: warehouses.map((w) => this.toView(w)),
    };
  }

  toView(w: Warehouse) {
    return {
      id: w.id,
      shopId: w.shopId,
      code: w.code,
      address: w.address,
      createdAt: w.createdAt,
    };
  }

  private async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    const allowed =
      this.rbac.can(actorRoles, Permission.ADD_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.VIEW_INVENTORY);
    if (!allowed) throw new ShopNotEligibleException('No inventory access');

    const shop = await this.shopsRepository.findByOwnerId(actorId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }
    return shop;
  }
}
