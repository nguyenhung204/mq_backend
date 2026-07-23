import { Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotFoundException,
} from '../../common/errors/domain.exceptions';
import { RbacService } from '../../common/rbac/rbac.service';
import { ShopsService } from '../shops/shops.service';

export type OrderAccessDeniedAs = 'forbidden' | 'not_found';

export interface AssertOrderResourceAccessInput {
  actorId: string;
  actorRoles: UserRole[];
  permission: Permission;
  shopId: string;
  /** When set, SELF scope may access if actor is the buyer. */
  buyerId?: string;
  /** Treat APPROVE like ALL for this check (cancel / RMA review). */
  allowApprove?: boolean;
  deniedAs?: OrderAccessDeniedAs;
}

export interface OrderListScopeFilter {
  buyerId?: string;
  shopId?: string;
}

/**
 * Shared order RBAC: permission gate + SELF / SHOP / ALL (/ APPROVE) resource checks.
 */
@Injectable()
export class OrderAccessService {
  constructor(
    private readonly rbac: RbacService,
    private readonly shopsService: ShopsService,
  ) {}

  requirePermission(actorRoles: UserRole[], permission: Permission): void {
    if (!this.rbac.can(actorRoles, permission)) {
      throw new ForbiddenActionException();
    }
  }

  /** ALL or APPROVE — admin/CS/accountant review paths. */
  requireReviewScope(actorRoles: UserRole[], permission: Permission): void {
    this.requirePermission(actorRoles, permission);
    const scope = this.rbac.getScope(actorRoles, permission);
    if (
      scope !== PermissionScope.ALL &&
      scope !== PermissionScope.APPROVE
    ) {
      throw new ForbiddenActionException();
    }
  }

  /** Platform-wide list/actions (admin inbox). */
  requireAllScope(actorRoles: UserRole[], permission: Permission): void {
    this.requirePermission(actorRoles, permission);
    if (this.rbac.getScope(actorRoles, permission) !== PermissionScope.ALL) {
      throw new ForbiddenActionException();
    }
  }

  async assertResourceAccess(
    input: AssertOrderResourceAccessInput,
  ): Promise<void> {
    const scope = this.rbac.getScope(input.actorRoles, input.permission);
    if (scope === PermissionScope.ALL) return;
    if (input.allowApprove && scope === PermissionScope.APPROVE) return;
    if (
      input.buyerId &&
      scope === PermissionScope.SELF &&
      input.actorId === input.buyerId
    ) {
      return;
    }
    if (scope === PermissionScope.SHOP) {
      const shop = await this.shopsService.resolveShopForInventoryActor(
        input.actorId,
      );
      if (shop.id === input.shopId) return;
    }
    if (input.deniedAs === 'not_found') {
      throw new OrderNotFoundException();
    }
    throw new ForbiddenActionException();
  }

  async resolveListFilter(
    actorId: string,
    actorRoles: UserRole[],
    permission: Permission,
  ): Promise<OrderListScopeFilter> {
    this.requirePermission(actorRoles, permission);
    const scope = this.rbac.getScope(actorRoles, permission);
    if (scope === PermissionScope.SELF) {
      return { buyerId: actorId };
    }
    if (scope === PermissionScope.SHOP) {
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      return { shopId: shop.id };
    }
    return {};
  }
}
