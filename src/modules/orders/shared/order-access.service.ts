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

  /**
   * N1: a staff account BOUND to a shop (users.shop_id) is confined to that shop's resources even where the matrix says ALL / APPROVE;
   * platform staff (no shop) and ADMIN / SUPER_ADMIN stay platform-wide. Throws as `deniedAs` when `shopId` is another shop.
   * Use it on every review / admin path that carries no other resource check.
   */
  async assertStaffShopConfinement(
    actorId: string,
    actorRoles: UserRole[],
    shopId: string,
    deniedAs: OrderAccessDeniedAs = 'forbidden',
  ): Promise<void> {
    const bound = await this.shopsService.resolveStaffBoundShopId(
      actorId,
      actorRoles,
    );
    if (bound && bound !== shopId) this.deny(deniedAs);
  }

  /** N1: the shop a platform-wide list must be limited to for this actor (null = no limit). */
  resolveStaffListShopId(
    actorId: string,
    actorRoles: UserRole[],
  ): Promise<string | null> {
    return this.shopsService.resolveStaffBoundShopId(actorId, actorRoles);
  }

  private deny(deniedAs: OrderAccessDeniedAs): never {
    if (deniedAs === 'not_found') throw new OrderNotFoundException();
    throw new ForbiddenActionException();
  }

  /**
   * Run right after a lookup by id: a caller with no tie to the record (not its buyer, not its shop, not staff who may reach it)
   * gets the same 404 as for an unknown id, so ids cannot be probed. The parties go on to the action's own checks (403 / 409).
   */
  async hideFromStrangers(
    actorId: string,
    actorRoles: UserRole[],
    record: { buyerId: string; shopId: string },
    notFound: Error,
  ): Promise<void> {
    if (record.buyerId === actorId) return;
    const bound = await this.shopsService.resolveStaffBoundShopId(actorId, actorRoles);
    if (bound) {
      if (bound === record.shopId) return;
      throw notFound;
    }
    if (actorRoles.some((r) => r !== UserRole.BUYER && r !== UserRole.SELLER)) return;
    const shop = await this.shopsService.resolveShopForInventoryActor(actorId).catch(() => null);
    if (shop?.id === record.shopId) return;
    // a suspended shop's owner may not act (403 from the action's own check), but is not a stranger to its orders
    if (!(await this.shopsService.isShopOwner(actorId, record.shopId))) throw notFound;
  }

  async assertResourceAccess(
    input: AssertOrderResourceAccessInput,
  ): Promise<void> {
    const scopes = this.collectGrantedScopes(
      input.actorRoles,
      input.permission,
    );

    // N1: ALL / APPROVE only reach every shop for platform staff; a bound staff member falls through to the SELF / SHOP checks below.
    if (
      scopes.has(PermissionScope.ALL) ||
      (input.allowApprove && scopes.has(PermissionScope.APPROVE))
    ) {
      const bound = await this.shopsService.resolveStaffBoundShopId(
        input.actorId,
        input.actorRoles,
      );
      if (!bound || bound === input.shopId) return;
    }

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

    this.deny(input.deniedAs ?? 'forbidden');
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
      // UI-14: "my orders" is the actor's own purchases, for staff too (bound to a shop or not)
      if (view === OrderListView.BUYER) return { buyerId: actorId };
      // N1: a staff account bound to a shop lists that shop only; platform staff see every shop
      const bound = await this.shopsService.resolveStaffBoundShopId(
        actorId,
        actorRoles,
      );
      if (!bound) return {};
      return { shopId: bound };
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
