import { Injectable } from '@nestjs/common';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { UserRole } from '../../../common/constants/user-role';
import { ForbiddenActionException } from '../../../common/errors/domain.exceptions';
import {
  PaginationInput,
  toPaginatedData,
} from '../../../common/pagination';
import { RbacService } from '../../../common/rbac/rbac.service';
import { ShopsService } from '../../shops/shops.service';
import {
  SellerSettlementRepository,
  SettlementListRow,
} from './seller-settlement.repository';

function toSettlementView(row: SettlementListRow) {
  return {
    id: row.id,
    shopId: row.shopId,
    orderId: row.orderId,
    orderCode: row.orderCode,
    amount: Number(row.amount),
    currency: row.currency,
    status: row.status,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class SellerSettlementService {
  constructor(
    private readonly settlementRepo: SellerSettlementRepository,
    private readonly shopsService: ShopsService,
    private readonly rbac: RbacService,
  ) {}

  /** Seller shop inbox — VIEW_TRANSACT SHOP (or ALL). */
  async listForActor(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & { status?: SettlementStatus },
  ) {
    const shopId = await this.resolveShopScope(actorId, actorRoles);
    return this.listInternal({
      shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });
  }

  /** Admin / accountant — VIEW_TRANSACT ALL; optional shopId. */
  async listAdmin(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & {
      status?: SettlementStatus;
      shopId?: string;
    },
  ) {
    if (!this.rbac.can(actorRoles, Permission.VIEW_TRANSACT)) {
      throw new ForbiddenActionException();
    }
    if (
      this.rbac.getScope(actorRoles, Permission.VIEW_TRANSACT) !==
      PermissionScope.ALL
    ) {
      throw new ForbiddenActionException();
    }

    // N1: a staff account bound to a shop lists that shop's settlements only (the shopId asked for is ignored)
    const bound = await this.shopsService.resolveStaffBoundShopId(actorId, actorRoles);
    return this.listInternal({
      shopId: bound ?? input.shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });
  }

  private async listInternal(
    filter: PaginationInput & {
      shopId?: string;
      status?: SettlementStatus;
    },
  ) {
    const status = filter.status ?? SettlementStatus.PENDING_RECONCILE;
    const [result, pendingTotal] = await Promise.all([
      this.settlementRepo.list({
        shopId: filter.shopId,
        status,
        page: filter.page,
        pageSize: filter.pageSize,
      }),
      this.settlementRepo.sumAmount({
        shopId: filter.shopId,
        status,
      }),
    ]);

    // Put pendingTotal on meta — ResponseInterceptor flattens { items, meta }
    // to data: items[] + top-level meta and would drop a sibling `summary`.
    const paginated = toPaginatedData(
      result.items.map(toSettlementView),
      result.total,
      { page: result.page, pageSize: result.pageSize },
    );

    return {
      message: 'Settlements retrieved successfully',
      data: {
        items: paginated.items,
        meta: {
          ...paginated.meta,
          pendingTotal: Number(pendingTotal),
          status,
          currency: ORDER_CURRENCY_TWD,
        },
      },
    };
  }

  private async resolveShopScope(
    actorId: string,
    actorRoles: UserRole[],
  ): Promise<string> {
    if (!this.rbac.can(actorRoles, Permission.VIEW_TRANSACT)) {
      throw new ForbiddenActionException();
    }

    const scope = this.rbac.getScope(actorRoles, Permission.VIEW_TRANSACT);
    if (scope !== PermissionScope.SHOP) {
      // ALL (admin/accountant) → GET /admin/settlements; SELF (buyer) → forbidden
      throw new ForbiddenActionException();
    }

    const shop =
      await this.shopsService.resolveShopForInventoryActor(actorId);
    return shop.id;
  }
}
