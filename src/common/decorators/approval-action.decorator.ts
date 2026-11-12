import { SetMetadata } from '@nestjs/common';

export const APPROVAL_ACTION_KEY = 'approvalAction';

/**
 * Marks a handler as an approve/reject/mark ("checker") action. Only handlers
 * carrying this marker may be called by a role whose scope for the required
 * permission is APPROVE; every other write still needs ALL/SELF/SHOP.
 * To exclude a role that shares the APPROVE cell, co-require a permission it
 * lacks (see mark-collected: PAYOUT_SELLER + CONFIG_FEE).
 */
export const ApprovalAction = () => SetMetadata(APPROVAL_ACTION_KEY, true);

export const SCOPED_ADMIN_ROUTE_KEY = 'scopedAdminRoute';

/**
 * Explicit allow marker for `/admin/*` handlers that legitimately serve
 * SHOP-scoped callers (the seller desk; the service enforces own-shop data).
 * Without it, `PermissionsGuard` requires ALL or APPROVE scope on `/admin/*`;
 * SELF scope (BUYER) is never accepted there, marker or not.
 */
export const ScopedAdminRoute = () => SetMetadata(SCOPED_ADMIN_ROUTE_KEY, true);
