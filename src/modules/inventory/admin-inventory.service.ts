import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipNotFoundException } from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { Product } from '../products/entities/product.entity';
import { ShopsRepository } from '../shops/shops.repository';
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
    private readonly usersService: UsersService,
    private readonly variantRepo: VariantRepository,
    @InjectRepository(Product)
    private readonly productsOrm: Repository<Product>,
  ) {}

  async listSlips(input: AdminListSlipsInput) {
    const result = await this.slipRepo.listAdmin({
      shopId: input.shopId,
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

  async getSlip(slipId: string) {
    const slip = await this.slipRepo.findById(slipId);
    if (!slip) throw new InventorySlipNotFoundException();
    const items = await this.itemRepo.findBySlipId(slip.id);

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.slipService.toView(slip, items),
    };
  }

  async listLedger(input: AdminListLedgerInput) {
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

  async approveSlip(actorId: string, slipId: string) {
    return this.slipService.processAsAdmin(actorId, slipId, 'approve');
  }

  async rejectSlip(actorId: string, slipId: string) {
    return this.slipService.processAsAdmin(actorId, slipId, 'reject');
  }
}
