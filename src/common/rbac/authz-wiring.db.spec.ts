jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { UserRole } from '../constants/user-role';
import { Actor, AuthzApp, bootAuthzApp, errShape, JWT_SECRET, signToken } from '../testing/authz-app-kit';
import { guardAllows, loadRouteTable, RouteRow } from '../testing/route-table';

/**
 * AREA E (1): authorization WIRING of the real app over HTTP, every route of the route table (read from the controller
 * metadata, so a new route is swept automatically).
 *
 * What it proves: JwtAuthGuard and PermissionsGuard are really on every route (not only declared), a request with no / forged /
 * expired / unknown-user / locked / pending / deleted credentials never reaches a handler, and a role the guard refuses gets a
 * 403 that carries nothing but the error envelope.
 * What it does NOT prove: that the matrix itself is right (role-permission.matrix*.spec and route-authz.spec own that); the
 * prediction for "role denied" comes from the same PermissionsGuard run in isolation, so a wrong matrix cell would be wrong in
 * both. Allowed roles are never swept here (a handler such as run-monthly or backups would do real work): their resource-level
 * checks are the job of authz-idor.db.spec.ts.
 *
 * Environment: real AppModule, scratch schema in TEST_DB_URL, Redis TEST_REDIS_URL (index 5); throttler storage neutralised
 * and any 429 fails the suite (afterEach).
 */
// public on purpose: no JwtAuthGuard. A new public route must be added here, with a reason, to pass.
const PUBLIC_ROUTES: Record<string, string> = {
  'GET /health': 'liveness probe',
  'POST /auth/register': 'sign-up',
  'POST /auth/register/verify-otp': 'sign-up OTP',
  'POST /auth/register/resend-otp': 'sign-up OTP',
  'POST /auth/forgot-password/request-otp': 'password reset',
  'POST /auth/forgot-password/reset': 'password reset',
  'POST /auth/sub-account/decline': 'the invited e-mail holder is not signed in (token in body)',
  'POST /auth/login': 'login',
  'POST /auth/refresh': 'refresh cookie',
  'GET /fx/rates': 'storefront display rates',
  'GET /banners': 'storefront',
  'GET /categories': 'storefront',
  'GET /products/listing': 'storefront',
  'GET /products/listing/:productId': 'storefront',
  'GET /reviews/featured': 'storefront',
  'GET /products/:productId/reviews/summary': 'storefront',
  'GET /products/:productId/reviews': 'storefront',
  'GET /shops/:shopId/storefront': 'storefront',
};

const ROLES: UserRole[] = [
  UserRole.BUYER,
  UserRole.SELLER,
  UserRole.WAREHOUSE,
  UserRole.CS,
  UserRole.ACCOUNTANT,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
];

describe('authorization wiring over HTTP (AREA E-1)', () => {
  let t: AuthzApp;
  const routes: RouteRow[] = loadRouteTable();
  const guarded = routes.filter((r) => r.jwt);
  const byRole = {} as Record<string, Actor>;
  const bad = {} as Record<string, Actor>;

  const urlOf = (r: RouteRow) => r.path.replace(/:(\w+)/g, () => randomUUID());
  const envelopeOnly = (body: any) => body && Object.keys(body).sort().join() === 'data,message,statusCode' && Object.keys(body.data ?? {}).every((k) => k === 'code' || k === 'details');

  beforeAll(async () => {
    t = await bootAuthzApp('wiring');
    for (const role of ROLES) byRole[role] = await t.mkUser({ roles: [role] });
    for (const status of ['LOCKED', 'PENDING', 'PENDING_ACTIVATION', 'DELETED']) bad[status] = await t.mkUser({ roles: ['BUYER'], status });
  }, 120_000);
  afterAll(async () => t.close());
  afterEach(() => expect(t.throttled()).toBe(0)); // a 429 would pass for "blocked": the harness must never answer one

  it('sanity: the route table is the real one and the app runs on the test Redis / scratch schema', () => {
    expect(routes.length).toBeGreaterThan(300);
    expect(guarded.length).toBeGreaterThan(280);
    expect(t.schema).toMatch(/^authz_wiring_/);
  });

  it('the set of routes without JwtAuthGuard equals the reviewed public list', () => {
    expect(routes.filter((r) => !r.jwt).map((r) => r.key).sort()).toEqual(Object.keys(PUBLIC_ROUTES).sort());
  });

  it('no token: 401 and only the error envelope on EVERY guarded route', async () => {
    const offenders: string[] = [];
    for (const r of guarded) {
      const res = await t.call(null, r.method, urlOf(r), { body: {} });
      if (res.status !== 401 || !envelopeOnly(res.body)) offenders.push(`${r.key} -> ${res.status}`);
    }
    expect(offenders).toEqual([]);
  }, 30_000);

  it('forged (wrong secret), expired and unknown-user tokens: 401 on every guarded route', async () => {
    const mk = (secret: string, sub: string, exp: string | number) => ({ token: signToken(sub, 'x@authz.test', secret, exp) });
    const forged = { ...byRole.SUPER_ADMIN, ...mk('another-secret-another-secret-another', byRole.SUPER_ADMIN.id, '1h') };
    // SQL-free expiry: a token whose exp is already in the past (jsonwebtoken accepts a negative expiresIn in seconds)
    const expired = { ...byRole.SUPER_ADMIN, ...mk(JWT_SECRET, byRole.SUPER_ADMIN.id, -60) };
    const ghost = { ...byRole.SUPER_ADMIN, ...mk(JWT_SECRET, randomUUID(), '1h') };
    const offenders: string[] = [];
    for (const [label, actor] of [['forged', forged], ['expired', expired], ['unknown-user', ghost]] as const) {
      for (const r of guarded) {
        const res = await t.call(actor, r.method, urlOf(r), { body: {} });
        if (res.status !== 401) offenders.push(`${label} ${r.key} -> ${res.status}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 30_000);

  it('a token of a LOCKED / PENDING / PENDING_ACTIVATION / DELETED account is refused on every guarded route (401 or 403)', async () => {
    const offenders: string[] = [];
    for (const [status, actor] of Object.entries(bad)) {
      for (const r of guarded) {
        const res = await t.call(actor, r.method, urlOf(r), { body: {} });
        if (![401, 403].includes(res.status) || !envelopeOnly(res.body)) offenders.push(`${status} ${r.key} -> ${res.status}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 30_000);

  it('a role the PermissionsGuard refuses gets exactly 403 FORBIDDEN (same body whatever the route), never a 2xx / 4xx from the handler', async () => {
    const offenders: string[] = [];
    const bodies = new Set<string>();
    let denied = 0;
    for (const r of guarded.filter((x) => x.permissions.length)) {
      for (const role of ROLES) {
        if (guardAllows(r, [role])) continue;
        denied += 1;
        const res = await t.call(byRole[role], r.method, urlOf(r), { body: {} });
        bodies.add(JSON.stringify(errShape(res)));
        if (res.status !== 403 || !envelopeOnly(res.body)) offenders.push(`${role} ${r.key} -> ${res.status}`);
      }
    }
    expect(denied).toBeGreaterThan(1000);
    expect(offenders).toEqual([]);
    expect([...bodies]).toEqual([JSON.stringify({ status: 403, code: 'FORBIDDEN', message: 'You do not have permission to perform this action' })]); // one shape: no route-specific text
  }, 30_000);

  it('routes with NO declared permission are exactly the self-scoped / public ones (they authorise inside the service)', () => {
    const open = guarded.filter((r) => r.permissions.length === 0).map((r) => r.key).sort();
    // each of these takes the account from the token (no foreign id) or gates by role inside its service; reviewed with route-authz.spec
    expect(open).toEqual(
      [
        'GET /admin/dashboard',
        'GET /admin/shops',
        'GET /admin/shops/:shopId',
        'GET /notifications',
        'GET /notifications/stream',
        'POST /auth/logout',
        'POST /notifications/read-all',
        'POST /notifications/:notificationId/read',
        'DELETE /notifications/:notificationId',
        'GET /seller/dashboard',
        'GET /shops/me',
        'GET /shops/:shopId/payment-profile',
        'POST /users/me/dsar',
        'POST /users/me/dsar/seller',
        'GET /users/me/dsar',
      ].sort(),
    );
  });
});
