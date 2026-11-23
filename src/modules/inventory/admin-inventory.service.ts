import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import {
  InventorySlipNotFoundException,
  ShopNotEligibleException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { Product } from '../products/entities/product.entity';
import { ShopsRepository } from '../shops/shops.repository';
import { ShopsService } from '../shops/shops.service';
import { UsersService } from '../users/users.service';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';
import { StockLedgerRepository } from './stock-ledger.repository';
import { StockLedgerService } from './stock-ledger.service';
import { VariantRepository } from './variant.repository';

export interface AdminListSlipsInput extends PaginationInput {
  status?: InventorySlipStatus;
  shopId?: string;
}

export interface AdminListLedgerInput extends PaginationInput {
  shopId: string;
  sku?: string;
  from?: Date;
  to?: Date;
}

@Injectable()
export class AdminInventoryService {
  constructor(
    private readonly slipRepo: InventorySlipRepository,
    private readonly itemRepo: InventorySlipItemRepository,
    private readonly slipService: InventorySlipService,
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly ledgerService: StockLedgerService,
    private readonly shopsRepo: ShopsRepository,
    private readonly shopsService: ShopsService,
    private readonly usersService: UsersService,
    private readonly variantRepo: VariantRepository,
    @InjectRepository(Product)
    private readonly productsOrm: Repository<Product>,
  ) {}

  /**
   * Shop the caller is confined to, or null when unrestricted.
   * ALL / APPROVE (WAREHOUSE, ADMIN, SUPER_ADMIN) keep cross-shop access unless the account is bound to a shop (N1); any other
   * non-NONE scope (SELLER = SHOP) is limited to their own shop, like InventorySlipService.process.
   * A requested shopId that is not the caller's own shop is refused.
   */
  private async confinedShopId(
    actor: AuthUser,
    permission: Permission,
    requestedShopId?: string,
  ): Promise<string | null> {
    const scope = resolvePermissionScope(actor.roles, permission);
    if (scope === PermissionScope.NONE) {
      throw new ShopNotEligibleException('No inventory access');
    }
    if (scope === PermissionScope.ALL || scope === PermissionScope.APPROVE) {
      // N1: a staff account bound to a shop (users.shop_id) is confined to it, like a seller; platform staff and admins stay unrestricted
      const bound = await this.shopsService.resolveStaffBoundShopId(actor.id, actor.roles);
      if (!bound) return null;
      if (requestedShopId && requestedShopId !== bound) {
        throw new ShopNotEligibleException('Shop not available');
      }
      return bound;
    }
    const own = await this.shopsService.resolveShopForInventoryActor(actor.id);
    if (requestedShopId && requestedShopId !== own.id) {
      throw new ShopNotEligibleException('Shop not available');
    }
    return own.id;
  }

  async listSlips(actor: AuthUser, input: AdminListSlipsInput) {
    const confined = await this.confinedShopId(
      actor,
      Permission.VIEW_INVENTORY,
      input.shopId,
    );
    const result = await this.slipRepo.listAdmin({
      shopId: confined ?? input.shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    const itemsBySlip = await this.itemRepo.findBySlipIds(
      result.items.map((s) => s.id),
    );

    // Collect all unique shopIds and createdByUserIds
    const shopIds = [...new Set(result.items.map((s) => s.shopId))];
    const userIds = [...new Set(result.items.map((s) => s.createdByUserId))];

    // Collect all SKUs across all slips to resolve product names
    const allItems = result.items.flatMap(
      (s) => itemsBySlip.get(s.id) ?? [],
    );
    const allSkus = [...new Set(allItems.map((i) => i.sku))];

    // Batch fetch shops, users, variants
    const [shops, users, variants] = await Promise.all([
      this.shopsRepo.findByIds(shopIds),
      this.usersService.findByIds(userIds),
      this.variantRepo.findBySkus(allSkus),
    ]);

    const shopMap = new Map(shops.map((s) => [s.id, s]));
    const userMap = new Map(users.map((u) => [u.id, u]));

    // Fetch products from variant productIds
    const productIds = [...new Set(variants.map((v) => v.productId))];
    const products =
      productIds.length > 0
        ? await this.productsOrm.find({ where: { id: In(productIds) } })
        : [];
    const productMap = new Map(products.map((p) => [p.id, p]));

    // Map sku -> productName (sku is unique per shop, variant has productId)
    const skuProductMap = new Map<string, string>();
    for (const v of variants) {
      const product = productMap.get(v.productId);
      if (product) {
        skuProductMap.set(`${v.shopId}:${v.sku}`, product.title);
      }
    }

    return {
      message: 'Inventory slips retrieved successfully',
      data: toPaginatedData(
        result.items.map((s) => {
          const view = this.slipService.toView(s, itemsBySlip.get(s.id) ?? []);
          return {
            ...view,
            shopName: shopMap.get(s.shopId)?.name ?? null,
            createdByName: userMap.get(s.createdByUserId)?.fullName ?? null,
            items: view.items.map((item) => ({
              ...item,
              productName:
                skuProductMap.get(`${s.shopId}:${item.sku}`) ?? null,
            })),
          };
        }),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getSlip(actor: AuthUser, slipId: string) {
    const confined = await this.confinedShopId(actor, Permission.VIEW_INVENTORY);
    const slip = confined
      ? await this.slipRepo.findByIdAndShop(slipId, confined)
      : await this.slipRepo.findById(slipId);
    if (!slip) throw new InventorySlipNotFoundException();
    const items = await this.itemRepo.findBySlipId(slip.id);

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.slipService.toView(slip, items),
    };
  }

  async listLedger(actor: AuthUser, input: AdminListLedgerInput) {
    await this.confinedShopId(actor, Permission.VIEW_INVENTORY, input.shopId);
    const result = await this.ledgerRepo.list({
      shopId: input.shopId,
      sku: input.sku,
      from: input.from,
      to: input.to,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Stock ledger retrieved successfully',
      data: toPaginatedData(
        result.items.map((e) => this.ledgerService.toView(e)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async approveSlip(actor: AuthUser, slipId: string) {
    const confined = await this.confinedShopId(actor, Permission.EDIT_INVENTORY);
    return this.slipService.processAsAdmin(actor.id, slipId, 'approve', confined);
  }

  async rejectSlip(actor: AuthUser, slipId: string) {
    const confined = await this.confinedShopId(actor, Permission.EDIT_INVENTORY);
    return this.slipService.processAsAdmin(actor.id, slipId, 'reject', confined);
  }
}
