/**
 * AC-G2 / AC-G3 / INV1 / INV2: enumerates every controller route from the real
 * Nest metadata and runs the REAL PermissionsGuard against the REAL matrix.
 * New routes or new approval markers fail here until someone lists them on
 * purpose.
 */
jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { ExecutionContext, RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as fs from 'fs';
import * as path from 'path';
import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import {
  APPROVAL_ACTION_KEY,
  SCOPED_ADMIN_ROUTE_KEY,
} from '../decorators/approval-action.decorator';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { PermissionsGuard } from '../guards/permissions.guard';
import { RbacService } from './rbac.service';

interface Route {
  key: string; // "POST /admin/payouts/:payoutId/approve"
  method: string;
  path: string;
  controller: string;
  handlerName: string;
  cls: new () => object;
  handler: () => void;
  permissions: Permission[];
  approval: boolean;
  scopedAdmin: boolean;
}

function controllerFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) controllerFiles(p, out);
    else if (p.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

function join(...parts: string[]): string {
  return (
    '/' +
    parts
      .map((p) => String(p ?? '').replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/')
  );
}

function loadRoutes(): Route[] {
  const reflector = new Reflector();
  const routes: Route[] = [];
  const srcRoot = path.join(__dirname, '..', '..');
  for (const file of controllerFiles(path.join(srcRoot)).sort()) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value !== 'function') continue;
      const cls = value as new () => object;
      const base: unknown = Reflect.getMetadata('path', cls);
      if (base === undefined) continue;
      for (const handlerName of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = (cls.prototype as Record<string, () => void>)[
          handlerName
        ];
        if (handlerName === 'constructor' || typeof handler !== 'function')
          continue;
        const methodId: number | undefined = Reflect.getMetadata(
          'method',
          handler,
        );
        if (methodId === undefined) continue;
        const sub = Reflect.getMetadata('path', handler) as string;
        const method = RequestMethod[methodId];
        const fullPath = join(base as string, sub);
        const targets = [handler, cls];
        routes.push({
          key: `${method} ${fullPath}`,
          method,
          path: fullPath,
          controller: name,
          handlerName,
          cls,
          handler,
          permissions:
            reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, targets) ??
            [],
          approval:
            reflector.getAllAndOverride<boolean>(APPROVAL_ACTION_KEY, targets) ===
            true,
          scopedAdmin:
            reflector.getAllAndOverride<boolean>(
              SCOPED_ADMIN_ROUTE_KEY,
              targets,
            ) === true,
        });
      }
    }
  }
  return routes;
}

const routes = loadRoutes();
const guard = new PermissionsGuard(new Reflector(), new RbacService());

function passes(route: Route, roles: UserRole[]): boolean {
  const ctx = {
    getHandler: () => route.handler,
    getClass: () => route.cls,
    switchToHttp: () => ({
      getRequest: () => ({ method: route.method, user: { id: 'u', roles } }),
    }),
  } as unknown as ExecutionContext;
  try {
    return guard.canActivate(ctx);
  } catch {
    return false;
  }
}

const isAdmin = (r: Route) => r.path === '/admin' || r.path.startsWith('/admin/');
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const rbac = new RbacService();

describe('route authorization enumeration', () => {
  it('finds the controllers (sanity)', () => {
    expect(routes.length).toBeGreaterThan(250);
    expect(routes.filter(isAdmin).length).toBeGreaterThan(120);
  });

  // ── AC-G2 ────────────────────────────────────────────────────────────
  const NO_PERMISSION_ADMIN_ROUTES: Record<string, string> = {
    'GET /admin/dashboard':
      'Service builds role-aware queues; only ALL/APPROVE grants unlock counts (admin-dashboard.service.spec INV1 test).',
    'GET /admin/shops':
      'AdminShopsService.assertCanReadAdminShops gates by APPROVE_SELLER / PAYOUT_SELLER ALL|APPROVE / VIEW_INVENTORY ALL.',
    'GET /admin/shops/:shopId':
      'Same gate as the list (assertCanReadAdminShops).',
  };

  it('every /admin/* route has @RequirePermissions or is allow-listed with a reason', () => {
    const without = routes
      .filter(isAdmin)
      .filter((r) => r.permissions.length === 0)
      .map((r) => r.key)
      .sort();
    expect(without).toEqual(Object.keys(NO_PERMISSION_ADMIN_ROUTES).sort());
  });

  // Routes that BUYER and/or SELLER may still reach on /admin/*. Each is
  // SELF/SHOP-scoped inside its service (see the per-module regression tests).
  const SCOPED_ADMIN_PREFIXES: Array<[string, string]> = [
    ['/admin/orders', 'Seller order desk (SHOP scope): OrderAccessService limits to own shop; force-paid/reject need ALL. BUYER (SELF) is denied here and uses /orders/*.'],
    ['/admin/rma', 'Seller RMA desk (SHOP scope): RmaService limits to own shop; force-* additionally need FORCE_ORDER_PAYMENT (A3). BUYER uses /rma/*.'],
    ['/admin/inventory', 'Seller inventory: slips/ledger scoped to own shop; no transfers here.'],
    ['/admin/promotions', 'Seller promo create/update (MANAGE_PROMO=SHOP); list/get/approve need APPROVE_PROMO.'],
    ['/admin/payouts', 'Seller reads own-shop reconciliation slips only (A1); create/approve/reject are staff only.'],
    ['/admin/finance/fee-periods', 'Seller reads own-shop fee marks only (A1).'],
    ['/admin/finance/shops', 'GET list only is reachable; mark-collected needs CONFIG_FEE (A1).'],
  ];

  it('BUYER gets 403 on every /admin/* route that declares permissions (no exceptions)', () => {
    const offenders = routes
      .filter(isAdmin)
      .filter((x) => x.permissions.length)
      .filter((r) => passes(r, [UserRole.BUYER]))
      .map((r) => r.key);
    expect(offenders).toEqual([]);
  });

  it('SELLER gets 403 on every /admin/* route except the documented scoped allow-list', () => {
    const offenders: string[] = [];
    for (const r of routes.filter(isAdmin).filter((x) => x.permissions.length)) {
      if (!passes(r, [UserRole.SELLER])) continue;
      const listed = SCOPED_ADMIN_PREFIXES.some(([p]) => r.path.startsWith(p));
      if (!listed) offenders.push(`${r.key}`);
    }
    expect(offenders).toEqual([]);
  });

  it('INV1: no /admin route readable by BUYER/SELLER outside the allow-list (N1 routes explicitly)', () => {
    const n1 = routes.filter(
      (r) =>
        r.path.startsWith('/admin/mlm') ||
        r.path.startsWith('/admin/commission') ||
        r.path.startsWith('/admin/dashboard') ||
        r.path.startsWith('/admin/settlements'),
    );
    expect(n1.length).toBeGreaterThan(15);
    for (const r of n1.filter((x) => x.permissions.length)) {
      expect({ k: r.key, buyer: passes(r, [UserRole.BUYER]) }).toEqual({
        k: r.key,
        buyer: false,
      });
      expect({ k: r.key, seller: passes(r, [UserRole.SELLER]) }).toEqual({
        k: r.key,
        seller: false,
      });
    }
  });

  it('the scoped-admin marker is only used by the documented controllers/handlers', () => {
    const marked = routes
      .filter((r) => r.scopedAdmin)
      .map((r) => r.key)
      .sort();
    const outside = marked.filter(
      (k) => !SCOPED_ADMIN_PREFIXES.some(([p]) => k.split(' ')[1].startsWith(p)),
    );
    expect(outside).toEqual([]);
  });

  // ── approval-marker inventory ────────────────────────────────────────
  const EXPECTED_APPROVAL_ROUTES = [
    'POST /admin/commission/periods/:yearMonth/mark-paid',
    'POST /admin/dsar/:id/approve',
    'POST /admin/dsar/:id/reject',
    'POST /admin/finance/configs/:configId/approve',
    'POST /admin/finance/configs/:configId/reject',
    'POST /admin/finance/shops/:shopId/fee-periods/:yearMonth/mark-collected',
    'POST /admin/payouts/:payoutId/approve',
    'POST /admin/payouts/:payoutId/reject',
    'POST /admin/products/:productId/approve',
    'POST /admin/products/:productId/reject',
    'POST /admin/promotions/:promotionId/approve',
    'POST /admin/promotions/:promotionId/reject',
    'POST /admin/shops/:shopId/approve',
    'POST /admin/shops/:shopId/reject',
    'POST /admin/wallet/payouts/:payoutId/approve',
    'POST /admin/wallet/payouts/:payoutId/reject',
  ].sort();

  it('the set of @ApprovalAction handlers equals the reviewed list', () => {
    expect(
      routes
        .filter((r) => r.approval)
        .map((r) => r.key)
        .sort(),
    ).toEqual(EXPECTED_APPROVAL_ROUTES);
  });

  it('A3: exactly the force-* / mark-refunded RMA routes co-require FORCE_ORDER_PAYMENT', () => {
    const withForce = routes
      .filter((r) => r.path.startsWith('/admin/rma'))
      .filter((r) => r.permissions.includes(Permission.FORCE_ORDER_PAYMENT))
      .map((r) => r.key)
      .sort();
    expect(withForce).toEqual(
      [
        'POST /admin/rma/:rmaId/force-accept-return',
        'POST /admin/rma/:rmaId/force-close-abandoned',
        'POST /admin/rma/:rmaId/force-close-goods-returned',
        'POST /admin/rma/:rmaId/force-complete',
        'POST /admin/rma/:rmaId/force-receive',
        'POST /admin/rma/:rmaId/force-refund-sent',
        'POST /admin/rma/:rmaId/mark-refunded',
      ].sort(),
    );
    // no force-* route is left without the co-requirement
    const forceRoutes = routes.filter(
      (r) => r.path.startsWith('/admin/rma') && /force-/.test(r.path),
    );
    expect(forceRoutes.length).toBe(6);
    for (const r of forceRoutes) {
      expect(r.permissions).toContain(Permission.FORCE_ORDER_PAYMENT);
    }
  });

  // ── INV2: no APPROVE-scope direct writes ────────────────────────────
  const ALL_ROLES = Object.values(UserRole);

  it('INV2: a role that passes a mutating route only on APPROVE scope must hit an @ApprovalAction route', () => {
    const offenders: string[] = [];
    for (const r of routes.filter((x) => MUTATING.has(x.method) && x.permissions.length)) {
      for (const role of ALL_ROLES) {
        if (!passes(r, [role])) continue;
        const approveOnly = r.permissions.some(
          (p) => rbac.getScope([role], p) === PermissionScope.APPROVE,
        );
        if (approveOnly && !r.approval) offenders.push(`${role} ${r.key}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // ── AC-G3 truth table ───────────────────────────────────────────────
  const R = UserRole;
  const find = (key: string) => {
    const r = routes.find((x) => x.key === key);
    if (!r) throw new Error(`route not found: ${key}`);
    return r;
  };

  // [route, ACCOUNTANT, ADMIN, SUPER_ADMIN, WAREHOUSE, CS, SELLER, BUYER]
  const T = true;
  const F = false;
  const TRUTH: Array<[string, boolean, boolean, boolean, boolean, boolean, boolean, boolean]> = [
    // finance config: maker = SUPER_ADMIN, checker = ACCOUNTANT (+SUPER_ADMIN)
    ['POST /admin/finance/configs', F, F, T, F, F, F, F],
    ['POST /admin/finance/configs/:configId/approve', T, F, T, F, F, F, F],
    ['POST /admin/finance/configs/:configId/reject', T, F, T, F, F, F, F],
    // wallet payouts
    ['POST /admin/wallet/payouts/:payoutId/approve', T, T, T, F, F, F, F],
    ['POST /admin/wallet/payouts/:payoutId/reject', T, T, T, F, F, F, F],
    ['POST /admin/wallet/payouts/:payoutId/process', F, F, T, F, F, F, F],
    // payout-resolve: direct SUPER_ADMIN action (PROCESS_PAYOUT), no approval marker
    ['POST /admin/wallet/payouts/:payoutId/resolve', F, F, T, F, F, F, F],
    ['POST /admin/wallet/payouts/:payoutId/transfer-failed', F, F, T, F, F, F, F],
    // wash-trading flags: audit-viewers only
    ['GET /admin/wash-trading-flags', F, T, T, F, F, F, F],
    // refund obligations: finance staff read only (ACCOUNTANT/ADMIN view, SUPER_ADMIN)
    ['GET /admin/orders/refund-obligations', T, T, T, F, F, F, F],
    ['GET /admin/orders/refund-obligations/:id', T, T, T, F, F, F, F],
    ['POST /admin/wallet/adjust', F, F, T, F, F, F, F],
    // seller payouts: maker = SUPER_ADMIN
    ['POST /admin/payouts', F, F, T, F, F, F, F],
    ['POST /admin/payouts/:payoutId/approve', T, T, T, F, F, F, F],
    ['POST /admin/payouts/:payoutId/reject', T, T, T, F, F, F, F],
    ['GET /admin/payouts', T, T, T, F, F, T, F], // SELLER: own shop only (service)
    ['GET /admin/payouts/:payoutId', T, T, T, F, F, T, F],
    // platform fee marks (A1)
    ['POST /admin/finance/shops/:shopId/fee-periods/:yearMonth/mark-collected', T, F, T, F, F, F, F],
    ['GET /admin/finance/fee-periods', T, T, T, F, F, T, F],
    // commission period mark-paid (matrix: ACCOUNTANT=P, ADMIN=N)
    ['POST /admin/commission/periods/:yearMonth/mark-paid', T, F, T, F, F, F, F],
    ['GET /admin/commission/periods', T, T, T, F, F, F, F],
    // money-moving jobs stay SUPER_ADMIN-only (P cells without approval route)
    ['POST /admin/mlm/commissions/run-monthly', F, F, T, F, F, F, F],
    ['POST /admin/mlm/commissions/run-quarterly', F, F, T, F, F, F, F],
    ['POST /admin/mlm/commissions/flush-pending', F, F, T, F, F, F, F],
    ['GET /admin/mlm/commissions/pending-summary', T, F, T, F, F, F, F], // read only; the release itself stays SUPER_ADMIN
    // R2a settings store: ADMIN (CONFIG_SYS = APPROVE scope) may read, only SUPER_ADMIN writes
    ['GET /admin/settings', F, T, T, F, F, F, F],
    ['GET /admin/settings/:key/history', F, T, T, F, F, F, F],
    ['PUT /admin/settings/:key', F, F, T, F, F, F, F],
    // C1-9 payment date edit: CONFIG_SYS without approval marker = SUPER_ADMIN only; the history read is like settings reads
    ['PATCH /admin/orders/:orderId/paid-at', F, F, T, F, F, F, F],
    ['GET /admin/orders/:orderId/paid-at-history', F, T, T, F, F, F, F],
    // R2b-e dividend: reads = VIEW_MLM_COMSN (staff only on /admin), writes = CONFIG_MLM without approval marker (SUPER_ADMIN only) for rates; slots and transfers = MANAGE_DIVIDEND_SLOTS (ADMIN and SUPER_ADMIN)
    ['GET /admin/dividend/rates', T, T, T, F, F, F, F],
    ['GET /admin/dividend/slots', T, T, T, F, F, F, F],
    ['GET /admin/dividend/slots/history', T, T, T, F, F, F, F],
    ['GET /admin/dividend/quarters/:quarter/report', T, T, T, F, F, F, F],
    ['POST /admin/dividend/rates', F, F, T, F, F, F, F],
    ['POST /admin/dividend/slots', F, T, T, F, F, F, F],
    ['POST /admin/dividend/slots/transfer', F, T, T, F, F, F, F],
    // C5 dividend settlements: reads = VIEW_MLM_COMSN; the run route = CONFIG_MLM without approval marker (SUPER_ADMIN only)
    ['GET /admin/dividend/settlements', T, T, T, F, F, F, F],
    ['GET /admin/dividend/settlements/:quarter', T, T, T, F, F, F, F],
    ['POST /admin/dividend/settlements/:quarter/run', F, F, T, F, F, F, F],
    // C5 owner routes (VIEW_WALLET, like the wallet): the account comes from the token, no id of another account is accepted
    ['GET /dividend/credits', T, T, T, F, F, T, T],
    ['GET /dividend/my-estimate', T, T, T, F, F, T, T],
    ['GET /dividend/credits/:id', T, T, T, F, F, T, T],
    // direct config writes
    ['PUT /admin/fx/rates', F, F, T, F, F, F, F],
    ['POST /admin/backups', F, F, T, F, F, F, F],
    ['PUT /admin/rbac/matrix/overrides', F, F, T, F, F, F, F],
    ['POST /admin/mlm/ranks', F, F, T, F, F, F, F],
    ['PATCH /admin/mlm/users/:userId/rank', F, F, T, F, F, F, F],
    // N1: MLM/commission reads are staff only
    ['GET /admin/mlm/users/:userId/full-tree', T, T, T, F, F, F, F],
    ['GET /admin/mlm/commissions/report', T, T, T, F, F, F, F],
    ['GET /admin/mlm/commissions/monthly-overview', T, T, T, F, F, F, F],
    ['GET /admin/mlm/commissions/loyalty-history/:userId', T, T, T, F, F, F, F], // MQ-08
    // approve seller / product / promo / DSAR
    ['POST /admin/shops/:shopId/approve', F, T, T, F, F, F, F],
    ['POST /admin/shops/:shopId/reject', F, T, T, F, F, F, F],
    ['POST /admin/products/:productId/approve', F, T, T, F, F, F, F],
    ['POST /admin/promotions/:promotionId/approve', F, T, T, F, F, F, F],
    ['POST /admin/dsar/:id/approve', F, T, T, F, F, F, F],
    // P cells with no approval semantics stay SUPER_ADMIN-only
    ['POST /admin/shops/:shopId/violation-lock', F, F, T, F, F, F, F],
    ['POST /admin/products/:productId/hide', F, F, T, F, F, F, F],
    ['PATCH /admin/staff/:userId/roles', F, F, T, F, F, F, F],
    ['POST /admin/staff/:userId/approve', F, F, T, F, F, F, F],
    ['POST /admin/dsar', F, F, T, F, F, F, F],
    ['POST /admin/dsar/:id/execute', F, F, T, F, F, F, F],
    // A3: force-* RMA escalation is ADMIN/SUPER_ADMIN only; normal RMA actions stay
    ['POST /admin/rma/:rmaId/force-complete', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/force-close-goods-returned', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/force-close-abandoned', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/mark-refunded', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/force-receive', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/force-accept-return', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/force-refund-sent', F, T, T, F, F, F, F],
    ['POST /admin/rma/:rmaId/resolve-dispute', F, T, T, T, T, T, F], // stays with CS (spec round 2)
    ['POST /admin/rma/:rmaId/approve', F, T, T, T, T, T, F], // SHOP seller desk + ALL staff; BUYER uses /rma/*
    // seller route: same PROCESS_RMA cells; CS / WAREHOUSE reach it too (ALL scope), so refundAmount is gated in RmaService.approve (C1-3 review M1), not here
    ['POST /rma/:rmaId/approve', F, T, T, T, T, T, T], // BUYER passes the guard (buyer RMA routes share PROCESS_RMA); the service shop check refuses a non-seller
    ['GET /admin/rma', F, T, T, T, T, T, F],
    ['POST /admin/orders/checkout', F, T, T, F, F, F, F], // admin-on-behalf checkout: staff only
    ['POST /admin/orders/shipping-quote', F, T, T, F, F, F, F],
    // MQ-01 manual orders: Admin / Super Admin only
    ['GET /admin/orders/manual/buyer', F, T, T, F, F, F, F],
    ['POST /admin/orders/manual/check-date', F, T, T, F, F, F, F],
    ['POST /admin/orders/manual', F, T, T, F, F, F, F],
    ['POST /admin/orders/:orderId/payment-proof', F, T, T, F, F, F, F],
    ['GET /admin/orders', T, T, T, T, T, T, F],
    // C2 refund cases: buyer / seller own routes (RESPOND_REFUND_CASE = BUYER self, SELLER shop; the service then requires being a party)
    ['GET /refund-cases/as-buyer', F, F, F, F, F, T, T],
    ['GET /refund-cases/as-seller', F, F, F, F, F, T, T],
    ['GET /refund-cases/:id', F, F, F, F, F, T, T],
    ['POST /refund-cases/:id/mark-paid', F, F, F, F, F, T, T],
    ['POST /refund-cases/:id/confirm', F, F, F, F, F, T, T],
    ['POST /refund-cases/:id/dispute', F, F, F, F, F, T, T],
    // C2-3 staff tracking: read = ADMIN, SUPER_ADMIN, ACCOUNTANT, CS; override = ADMIN, SUPER_ADMIN only
    ['GET /admin/refund-cases', T, T, T, F, T, F, F],
    ['GET /admin/refund-cases/summary', T, T, T, F, T, F, F],
    ['GET /admin/refund-cases/shops', T, T, T, F, T, F, F],
    ['GET /admin/refund-cases/:id', T, T, T, F, T, F, F],
    ['POST /admin/refund-cases/:id/override', F, T, T, F, F, F, F],
    // C2-4 accounting exports: ACCOUNTANT, ADMIN, SUPER_ADMIN
    ['GET /admin/accounting-export/refund-cases', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/refund-cases/summary', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/commission-ledger', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/commission-ledger/summary', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/wallet-transactions', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/wallet-transactions/summary', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/dividend-settlements', T, T, T, F, F, F, F],
    ['GET /admin/accounting-export/dividend-settlements/summary', T, T, T, F, F, F, F],
    // C3a: every signed-in role may choose the region it is in, about itself only (the route takes no user id)
    ['PATCH /users/me/region', T, T, T, T, T, T, T],
    // C4 sub-accounts: the owner routes are BUYER / SELLER only (SELF, no id in the route); staff cannot use them, they use /admin/accounts
    ['POST /sub-accounts', F, F, F, F, F, T, T],
    ['GET /sub-accounts', F, F, F, F, F, T, T],
    ['POST /sub-accounts/invites', F, F, F, F, F, T, T],
    ['GET /sub-accounts/invites', F, F, F, F, F, T, T],
    ['DELETE /sub-accounts/invites/:id', F, F, F, F, F, T, T],
    ['DELETE /sub-accounts/:id', F, F, F, F, F, T, T], // withdraw an unclaimed sub-account of mine
    // C4 staff: create on behalf = ADMIN / SUPER_ADMIN (ALL, no approval route); reads = VIEW_USERS (ACCOUNTANT, ADMIN, SUPER_ADMIN)
    ['POST /admin/accounts/:id/sub-accounts', F, T, T, F, F, F, F],
    ['GET /admin/accounts/:id/sub-accounts', T, T, T, F, F, F, F],
    ['GET /admin/accounts/:id/root', T, T, T, F, F, F, F],
    ['POST /admin/accounts/:id/discard-pending', F, T, T, F, F, F, F],
  ];

  it.each(TRUTH)('truth table: %s', (key, acc, adm, sup, wh, cs, sel, buy) => {
    const r = find(key);
    expect({
      ACCOUNTANT: passes(r, [R.ACCOUNTANT]),
      ADMIN: passes(r, [R.ADMIN]),
      SUPER_ADMIN: passes(r, [R.SUPER_ADMIN]),
      WAREHOUSE: passes(r, [R.WAREHOUSE]),
      CS: passes(r, [R.CS]),
      SELLER: passes(r, [R.SELLER]),
      BUYER: passes(r, [R.BUYER]),
    }).toEqual({
      ACCOUNTANT: acc,
      ADMIN: adm,
      SUPER_ADMIN: sup,
      WAREHOUSE: wh,
      CS: cs,
      SELLER: sel,
      BUYER: buy,
    });
  });

  it('C2: refund-case routes use the new permissions; own routes sit outside /admin, tracking static paths precede :id', () => {
    const own = routes.filter((r) => r.path.startsWith('/refund-cases'));
    expect(own.length).toBe(6);
    for (const r of own) expect(r.permissions).toEqual([Permission.RESPOND_REFUND_CASE]);
    const adm = routes.filter((r) => r.path.startsWith('/admin/refund-cases'));
    expect(adm.map((r) => [r.key, r.permissions])).toEqual(
      expect.arrayContaining([
        ['GET /admin/refund-cases', [Permission.VIEW_REFUND_CASES]],
        ['GET /admin/refund-cases/summary', [Permission.VIEW_REFUND_CASES]],
        ['GET /admin/refund-cases/shops', [Permission.VIEW_REFUND_CASES]],
        ['GET /admin/refund-cases/:id', [Permission.VIEW_REFUND_CASES]],
        ['POST /admin/refund-cases/:id/override', [Permission.OVERRIDE_REFUND_CASE]],
      ]),
    );
    expect(adm).toHaveLength(5);
    // no refund-case route is an approval action: nobody holds APPROVE scope on these permissions
    expect(adm.concat(own).some((r) => r.approval)).toBe(false);
    for (const [ctrl, statics, param] of [
      ['AdminRefundCasesController', ['list', 'summary', 'shops'], 'get'],
      ['RefundCasesController', ['asBuyer', 'asSeller'], 'get'],
    ] as const) {
      const cls = routes.find((r) => r.controller === ctrl)!.cls.prototype as Record<string, unknown>;
      const names = Object.getOwnPropertyNames(cls);
      for (const st of statics) expect(names.indexOf(st)).toBeLessThan(names.indexOf(param));
    }
    for (const r of routes.filter((x) => x.path.startsWith('/admin/accounting-export'))) {
      expect(r.permissions).toEqual([Permission.EXPORT_ACCOUNTING]);
      expect(r.method).toBe('GET');
    }
  });

  it('payout-resolve is a direct action: PROCESS_PAYOUT, never an @ApprovalAction', () => {
    const r = find('POST /admin/wallet/payouts/:payoutId/resolve');
    expect(r.permissions).toEqual([Permission.PROCESS_PAYOUT]);
    expect(r.approval).toBe(false);
  });

  it('refund-obligation routes are read only (GET) and registered before any :orderId route', () => {
    const under = routes.filter((r) => r.path.startsWith('/admin/orders/refund-obligations'));
    expect(under.map((r) => r.method)).toEqual(['GET', 'GET']);
    const ctrl = under[0].cls.prototype as Record<string, unknown>;
    const names = Object.getOwnPropertyNames(ctrl);
    const idx = names.indexOf(under[0].handlerName);
    const paramGet = routes.filter(
      (r) => r.cls === under[0].cls && r.method === 'GET' && r.path.startsWith('/admin/orders/:'),
    );
    for (const p of paramGet) expect(names.indexOf(p.handlerName)).toBeGreaterThan(idx);
  });
});
