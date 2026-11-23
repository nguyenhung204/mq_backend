import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { UserRole } from '../../common/constants/user-role';
import { InventorySlipNotFoundException } from '../../common/errors/domain.exceptions';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RbacService } from '../../common/rbac/rbac.service';
import { listenLoopback } from '../../common/testing/loopback';
import { ShopsRepository } from '../shops/shops.repository';
import { ShopsService } from '../shops/shops.service';
import { UsersService } from '../users/users.service';
import { AdminInventoryController } from './admin-inventory.controller';
import { AdminInventoryService } from './admin-inventory.service';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';
import { StockLedgerRepository } from './stock-ledger.repository';
import { StockLedgerService } from './stock-ledger.service';
import { VariantRepository } from './variant.repository';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Product } from '../products/entities/product.entity';

/**
 * /admin/inventory is @ScopedAdminRoute, so a SELLER (SHOP scope) reaches it. The service must confine
 * them to their own shop; WAREHOUSE / SUPER_ADMIN stay unconfined. Real controller, real
 * PermissionsGuard + RbacService + AdminInventoryService over in-memory repositories.
 */
const SHOP_A = '11111111-1111-4111-8111-111111111111';
const SHOP_B = '22222222-2222-4222-8222-222222222222';
const SLIP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SLIP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Slip = { id: string; shopId: string; status: InventorySlipStatus; createdByUserId: string };
const slips: Slip[] = [];
const ledger = [
  { id: 'l-a', shopId: SHOP_A, sku: 'SKU-A' },
  { id: 'l-b', shopId: SHOP_B, sku: 'SKU-B' },
];
const approvedWith: Array<{ slipId: string; shopId: string | null }> = [];

describe('/admin/inventory confinement (HTTP, real guards)', () => {
  let app: INestApplication;
  let baseUrl: string;

  const as = (user: string) => ({ 'x-test-user': user });
  const USERS: Record<string, { id: string; roles: UserRole[] }> = {
    sellerA: { id: 'seller-a', roles: [UserRole.SELLER] },
    sellerB: { id: 'seller-b', roles: [UserRole.SELLER] },
    warehouse: { id: 'wh-1', roles: [UserRole.WAREHOUSE] },
    admin: { id: 'admin-1', roles: [UserRole.ADMIN] },
    superAdmin: { id: 'sa-1', roles: [UserRole.SUPER_ADMIN] },
  };
  const OWN_SHOP: Record<string, string> = { 'seller-a': SHOP_A, 'seller-b': SHOP_B };

  beforeEach(() => {
    slips.length = 0;
    slips.push(
      { id: SLIP_A, shopId: SHOP_A, status: InventorySlipStatus.PENDING, createdByUserId: 'seller-a' },
      { id: SLIP_B, shopId: SHOP_B, status: InventorySlipStatus.PENDING, createdByUserId: 'seller-b' },
    );
    approvedWith.length = 0;
  });

  beforeAll(async () => {
    const slipRepo = {
      listAdmin: async (f: { shopId?: string; status?: InventorySlipStatus; page: number; pageSize: number }) => {
        const items = slips.filter((s) => (!f.shopId || s.shopId === f.shopId) && (!f.status || s.status === f.status));
        return { items, total: items.length, page: f.page, pageSize: f.pageSize };
      },
      findById: async (id: string) => slips.find((s) => s.id === id) ?? null,
      findByIdAndShop: async (id: string, shopId: string) =>
        slips.find((s) => s.id === id && s.shopId === shopId) ?? null,
    };
    const slipService = {
      toView: (s: Slip, items: unknown[]) => ({ id: s.id, shopId: s.shopId, status: s.status, items }),
      // mirrors processInternal: a confining shopId narrows the slip lookup
      processAsAdmin: async (_actor: string, slipId: string, _action: string, shopId: string | null = null) => {
        const slip = slips.find((s) => s.id === slipId && (!shopId || s.shopId === shopId));
        if (!slip) throw new InventorySlipNotFoundException();
        approvedWith.push({ slipId, shopId });
        slip.status = InventorySlipStatus.APPROVED;
        return { message: 'ok', data: { id: slip.id } };
      },
    };
    const mod = await Test.createTestingModule({
      controllers: [AdminInventoryController],
      providers: [
        AdminInventoryService,
        RbacService,
        PermissionsGuard,
        { provide: InventorySlipRepository, useValue: slipRepo },
        { provide: InventorySlipItemRepository, useValue: { findBySlipIds: async () => new Map(), findBySlipId: async () => [] } },
        { provide: InventorySlipService, useValue: slipService },
        {
          provide: StockLedgerRepository,
          useValue: {
            list: async (f: { shopId: string; page: number; pageSize: number }) => {
              const items = ledger.filter((l) => l.shopId === f.shopId);
              return { items, total: items.length, page: f.page, pageSize: f.pageSize };
            },
          },
        },
        { provide: StockLedgerService, useValue: { toView: (e: unknown) => e } },
        { provide: ShopsRepository, useValue: { findByIds: async () => [] } },
        {
          provide: ShopsService,
          useValue: { resolveShopForInventoryActor: async (id: string) => ({ id: OWN_SHOP[id] }), resolveStaffBoundShopId: async () => null /* N1: platform staff and admins are not bound */ },
        },
        { provide: UsersService, useValue: { findByIds: async () => [] } },
        { provide: VariantRepository, useValue: { findBySkus: async () => [] } },
        { provide: getRepositoryToken(Product), useValue: { find: async () => [] } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { headers: Record<string, string>; user?: unknown } } }) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = USERS[req.headers['x-test-user']];
          return Boolean(req.user);
        },
      })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalFilters(new AllExceptionsFilter({ error: jest.fn(), warn: jest.fn(), info: jest.fn() } as never));
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
  });

  const ids = (res: request.Response): string[] =>
    (res.body.data?.data?.items ?? res.body.data?.items ?? res.body.items ?? []).map((i: { id: string }) => i.id);

  describe('list slips', () => {
    it('seller B without filter sees only shop B slips', async () => {
      const res = await request(baseUrl).get('/admin/inventory/slips').set(as('sellerB'));
      expect(res.status).toBe(200);
      expect(ids(res)).toEqual([SLIP_B]);
    });
    it('seller B asking for shop A is refused, never shop A data', async () => {
      const res = await request(baseUrl).get(`/admin/inventory/slips?shopId=${SHOP_A}`).set(as('sellerB'));
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain(SLIP_A);
    });
    it('seller A sees its own slip, also with its own shopId filter', async () => {
      const a = await request(baseUrl).get('/admin/inventory/slips').set(as('sellerA'));
      expect(ids(a)).toEqual([SLIP_A]);
      const b = await request(baseUrl).get(`/admin/inventory/slips?shopId=${SHOP_A}`).set(as('sellerA'));
      expect(b.status).toBe(200);
      expect(ids(b)).toEqual([SLIP_A]);
    });
    it.each(['warehouse', 'admin', 'superAdmin'])('%s still sees every shop and may filter by any shop', async (u) => {
      const all = await request(baseUrl).get('/admin/inventory/slips').set(as(u));
      expect(ids(all).sort()).toEqual([SLIP_A, SLIP_B].sort());
      const one = await request(baseUrl).get(`/admin/inventory/slips?shopId=${SHOP_A}`).set(as(u));
      expect(ids(one)).toEqual([SLIP_A]);
    });
  });

  describe('get slip', () => {
    it('seller B cannot read shop A slip (404), can read its own', async () => {
      const other = await request(baseUrl).get(`/admin/inventory/slips/${SLIP_A}`).set(as('sellerB'));
      expect(other.status).toBe(404);
      expect(JSON.stringify(other.body)).not.toContain(SHOP_A);
      const own = await request(baseUrl).get(`/admin/inventory/slips/${SLIP_B}`).set(as('sellerB'));
      expect(own.status).toBe(200);
    });
    it.each(['warehouse', 'admin', 'superAdmin'])('%s reads any shop slip', async (u) => {
      const res = await request(baseUrl).get(`/admin/inventory/slips/${SLIP_A}`).set(as(u));
      expect(res.status).toBe(200);
    });
  });

  describe('ledger', () => {
    it('seller B cannot read shop A ledger, can read its own', async () => {
      const other = await request(baseUrl).get(`/admin/inventory/ledger?shopId=${SHOP_A}`).set(as('sellerB'));
      expect(other.status).toBe(403);
      expect(JSON.stringify(other.body)).not.toContain('SKU-A');
      const own = await request(baseUrl).get(`/admin/inventory/ledger?shopId=${SHOP_B}`).set(as('sellerB'));
      expect(own.status).toBe(200);
      expect(JSON.stringify(own.body)).toContain('SKU-B');
    });
    it.each(['warehouse', 'admin', 'superAdmin'])('%s reads any shop ledger', async (u) => {
      const res = await request(baseUrl).get(`/admin/inventory/ledger?shopId=${SHOP_A}`).set(as(u));
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).toContain('SKU-A');
    });
  });

  describe('approve / reject', () => {
    it('seller B cannot approve or reject a shop A slip: 404 and the slip stays PENDING', async () => {
      const approve = await request(baseUrl)
        .post(`/admin/inventory/slips/${SLIP_A}/approve`)
        .set(as('sellerB'))
        .set('Idempotency-Key', '33333333-3333-4333-8333-333333333333');
      expect(approve.status).toBe(404);
      const reject = await request(baseUrl).post(`/admin/inventory/slips/${SLIP_A}/reject`).set(as('sellerB'));
      expect(reject.status).toBe(404);
      expect(slips.find((s) => s.id === SLIP_A)?.status).toBe(InventorySlipStatus.PENDING);
      expect(approvedWith).toEqual([]);
    });
    it('seller A may still approve a slip of its own shop (confined to that shop)', async () => {
      const res = await request(baseUrl)
        .post(`/admin/inventory/slips/${SLIP_A}/approve`)
        .set(as('sellerA'))
        .set('Idempotency-Key', '44444444-4444-4444-8444-444444444444');
      expect(res.status).toBe(200);
      expect(approvedWith).toEqual([{ slipId: SLIP_A, shopId: SHOP_A }]);
    });
    // ADMIN holds EDIT_INVENTORY at APPROVE scope and these handlers carry no approval marker, so the
    // guard refuses it (maker/checker); pinned so the confinement change cannot widen or narrow it.
    it('admin is refused 403 by the guard on approve and reject (unchanged)', async () => {
      const approve = await request(baseUrl)
        .post(`/admin/inventory/slips/${SLIP_B}/approve`)
        .set(as('admin'))
        .set('Idempotency-Key', '66666666-6666-4666-8666-666666666666');
      const reject = await request(baseUrl).post(`/admin/inventory/slips/${SLIP_B}/reject`).set(as('admin'));
      expect([approve.status, reject.status]).toEqual([403, 403]);
      expect(approvedWith).toEqual([]);
    });
    it.each(['warehouse', 'superAdmin'])('%s approves any shop slip unconfined', async (u) => {
      const res = await request(baseUrl)
        .post(`/admin/inventory/slips/${SLIP_B}/approve`)
        .set(as(u))
        .set('Idempotency-Key', '55555555-5555-4555-8555-555555555555');
      expect(res.status).toBe(200);
      expect(approvedWith).toEqual([{ slipId: SLIP_B, shopId: null }]);
    });
  });
});
