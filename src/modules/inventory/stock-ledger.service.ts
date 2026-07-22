import { Injectable } from '@nestjs/common';
import { Permission } from '../../common/constants/permissions';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import { ShopNotEligibleException } from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { ShopsRepository } from '../shops/shops.repository';
import { StockLedger } from './entities/stock-ledger.entity';
import { StockLedgerRepository } from './stock-ledger.repository';

export interface ListLedgerInput extends PaginationInput {
  sku?: string;
  from?: Date;
  to?: Date;
}

@Injectable()
export class StockLedgerService {
  constructor(
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly rbac: RbacService,
  ) {}

  async list(
    actorId: string,
    actorRoles: UserRole[],
    input: ListLedgerInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const result = await this.ledgerRepo.list({
      shopId: shop.id,
      sku: input.sku,
      from: input.from,
      to: input.to,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Stock ledger retrieved successfully',
      data: toPaginatedData(
        result.items.map((e) => this.toView(e)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  toView(e: StockLedger) {
    return {
      id: e.id,
      slipId: e.slipId,
      slipItemId: e.slipItemId,
      sku: e.sku,
      type: e.type,
      quantity: e.quantity,
      quantityBefore: e.quantityBefore,
      quantityAfter: e.quantityAfter,
      recordedAt: e.recordedAt,
    };
  }

  private async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    if (!this.rbac.can(actorRoles, Permission.VIEW_INVENTORY)) {
      throw new ShopNotEligibleException('No inventory access');
    }

    const shop = await this.shopsRepository.findByOwnerId(actorId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }
    return shop;
  }
}
