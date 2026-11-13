import { Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { RbacService } from '../../../common/rbac/rbac.service';
import { ShopsService } from '../../shops/shops.service';
import { OrderListView } from '../dto/list-orders-query.dto';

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
 *
 * Detail (assertResourceAccess): dual-role OR — SELF as buyer or SHOP as seller.
 * List (resolveListFilter): one inbox at a time — never mix purchases into shop inbox.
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

  /** True for staff roles with ALL or APPROVE scope on `permission`. */
  hasReviewScope(actorRoles: UserRole[], permission: Permission): boolean {
    const scope = this.rbac.getScope(actorRoles, permission);
    return scope === PermissionScope.ALL || scope === PermissionScope.APPROVE;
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
    const scopes = this.collectGrantedScopes(
      input.actorRoles,
      input.permission,
    );

    if (scopes.has(PermissionScope.ALL)) return;
    if (input.allowApprove && scopes.has(PermissionScope.APPROVE)) return;

    if (
      input.buyerId &&
      scopes.has(PermissionScope.SELF) &&
      input.actorId === input.buyerId
    ) {
      return;
    }

    if (scopes.has(PermissionScope.SHOP)) {
      try {
        const shop = await this.shopsService.resolveShopForInventoryActor(
          input.actorId,
        );
        if (shop.id === input.shopId) return;
      } catch {
        // No eligible shop — fall through; SELF may already have matched above.
      }
    }

    if (input.deniedAs === 'not_found') {
      throw new OrderNotFoundException();
    }
    throw new ForbiddenActionException();
  }

  /**
   * List filter for one inbox.
   * - `view=buyer` → purchases (SELF)
   * - `view=shop` → shop sales (SHOP)
   * - omitted → highest scope only (BUYER+SELLER → SHOP, not OR)
   */
  async resolveListFilter(
    actorId: string,
    actorRoles: UserRole[],
    permission: Permission,
    view?: OrderListView,
  ): Promise<OrderListScopeFilter> {
    this.requirePermission(actorRoles, permission);
    const scopes = this.collectGrantedScopes(actorRoles, permission);

    if (scopes.has(PermissionScope.ALL)) {
      return {};
    }

    if (view === OrderListView.BUYER) {
      if (!scopes.has(PermissionScope.SELF)) {
        throw new ForbiddenActionException();
      }
      return { buyerId: actorId };
    }

    if (view === OrderListView.SHOP) {
      if (!scopes.has(PermissionScope.SHOP)) {
        throw new ForbiddenActionException();
      }
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      return { shopId: shop.id };
    }

    // Default: highest scope only — never OR purchases into seller inbox.
    const best = this.rbac.getScope(actorRoles, permission);
    if (best === PermissionScope.SELF) {
      return { buyerId: actorId };
    }
    if (best === PermissionScope.SHOP) {
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      return { shopId: shop.id };
    }

    return {};
  }

  /** Distinct non-NONE scopes granted by any of the actor's roles. */
  private collectGrantedScopes(
    actorRoles: UserRole[],
    permission: Permission,
  ): Set<PermissionScope> {
    const scopes = new Set<PermissionScope>();
    for (const role of actorRoles) {
      const scope = this.rbac.getRoleScope(role, permission);
      if (scope !== PermissionScope.NONE) {
        scopes.add(scope);
      }
    }
    return scopes;
  }
}
