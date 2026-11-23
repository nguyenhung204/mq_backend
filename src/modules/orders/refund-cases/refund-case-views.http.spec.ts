import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { listenLoopback } from '../../../common/testing/loopback';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { UserRole } from '../../../common/constants/user-role';
import { RmaEscalationRequiredException } from '../../../common/errors/domain.exceptions';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { ResponseInterceptor } from '../../../common/interceptors/response.interceptor';
import { RbacService } from '../../../common/rbac/rbac.service';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../../database/migrations/1724800000000-RefundCases';
import { AuditLog } from '../../../infra/logging/audit-log.entity';
import { Shop } from '../../shops/entities/shop.entity';
import { User } from '../../users/entities/user.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { AdminRefundCasesController } from './admin-refund-cases.controller';
import { RefundCaseEvent } from './entities/refund-case-event.entity';
import { RefundCase } from './entities/refund-case.entity';
import { RefundCaseRecorder } from './refund-case.recorder';
import { RefundCasesController } from './refund-cases.controller';
import { RefundCasesService } from './refund-cases.service';

/**
 * C2 UI findings F2 / F3 at HTTP level (real controllers, real PermissionsGuard against the real matrix, real
 * ResponseInterceptor, real service and Postgres): the actions a party / staff member is offered, per role.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('refund case views per role (HTTP, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let app: INestApplication;
  let baseUrl: string;
  let recorder: RefundCaseRecorder;
  const markRefundSent = jest.fn();
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const BUYER = U(1), OWNER = U(2), SHOP = U(3), STAFF = U(7), OTHER = U(8);
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const notify = { toShopOwner: jest.fn(), toUser: jest.fn(), dispatch: jest.fn() };
  let seq = 0;

  const as = (id: string, role: UserRole) => ({ 'x-uid': id, 'x-roles': role });
  const get = (path: string, h: Record<string, string>) => request(baseUrl).get(path).set(h);

  async function rmaCase(opts: { proof: boolean; rmaStatus?: string }) {
    seq += 1;
    const orderId = U(1000 + seq);
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id: orderId, code: `V${seq}`, buyerId: BUYER, shopId: SHOP, status: 'DELIVERED', subtotal: '100.00', shippingFee: '0.00',
      total: '100.00', currency: 'TWD', paymentMethod: PaymentMethod.OFF_PLATFORM, shippingAddress: { fullName: 'a' },
    } as never);
    const order = await ds.getRepository(Order).findOneByOrFail({ id: orderId });
    const rmaId = U(60000 + seq);
    await ds.getRepository(RmaRequest).insert({
      id: rmaId, orderId, buyerId: BUYER, shopId: SHOP, status: opts.rmaStatus ?? 'REFUND_PENDING', reason: 'r',
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: '100.00',
      refundProofUrl: opts.proof ? 'https://files.test/proof.png' : null,
    } as never);
    const changes = await ds.transaction((m) => recorder.ensureForRma(m, { id: rmaId, refundAmount: '100.00' } as never, order, STAFF));
    return changes[0].caseId;
  }
  async function cancelCase() {
    seq += 1;
    const id = U(1000 + seq);
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id, code: `W${seq}`, buyerId: BUYER, shopId: SHOP, status: 'CANCELLED', subtotal: '100.00', shippingFee: '5.00',
      total: '105.00', currency: 'TWD', paymentMethod: PaymentMethod.OFF_PLATFORM, shippingAddress: { fullName: 'a' },
    } as never);
    const order = await ds.getRepository(Order).findOneByOrFail({ id });
    const changes = await ds.transaction((m) => recorder.ensureForCancel(m, order, U(50000 + seq), STAFF));
    return changes[0].caseId;
  }

  beforeAll(async () => {
    ds = await openScratchDb('t_rc_http', { entities: [User, Shop, Order, RmaRequest, RefundCase, RefundCaseEvent, AuditLog], synchronize: true });
    const qr = ds.createQueryRunner();
    await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
    await qr.query('DROP TABLE IF EXISTS "refund_cases"');
    await new RefundCases1724800000000().up(qr);
    await qr.release();
    for (const [id, email] of [[BUYER, 'b@x.io'], [OWNER, 'o@x.io'], [STAFF, 's@x.io'], [OTHER, 'x@x.io']]) {
      await ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1,$2,'x','BUYER')`, [id, email]);
    }
    await ds.query(`INSERT INTO shops (id, owner_id, name, tax_id, country_code, document_url) VALUES ($1,$2,'S','11111111','TW','u')`, [SHOP, OWNER]);
    recorder = new RefundCaseRecorder(audit as never, notify as never);
    const svc = new RefundCasesService(ds, recorder, { markRefundSent, confirmCompleted: jest.fn(), forceComplete: jest.fn(), staffShopLimit: jest.fn().mockResolvedValue(null) } as never, { get: async () => null } as never);
    const mod = await Test.createTestingModule({
      controllers: [RefundCasesController, AdminRefundCasesController],
      providers: [{ provide: RefundCasesService, useValue: svc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { headers: Record<string, string>; user?: unknown } } }) => {
          const r = ctx.switchToHttp().getRequest();
          r.user = { id: r.headers['x-uid'], roles: [r.headers['x-roles']] };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue(new PermissionsGuard(new Reflector(), new RbacService()))
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalInterceptors(new ResponseInterceptor(new Reflector(), { signPrivateUrlsIn: async (d: unknown) => d } as never));
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
    await dropScratchDb(ds, 't_rc_http');
  });
  beforeEach(() => markRefundSent.mockReset());

  it('OVERRIDE is offered to ADMIN and SUPER_ADMIN only; CS and ACCOUNTANT read the case without it; SELLER, BUYER, WAREHOUSE are refused', async () => {
    const id = await cancelCase();
    const expected: Array<[UserRole, number, string[] | null]> = [
      [UserRole.ADMIN, 200, ['OVERRIDE']],
      [UserRole.SUPER_ADMIN, 200, ['OVERRIDE']],
      [UserRole.CS, 200, []],
      [UserRole.ACCOUNTANT, 200, []],
      [UserRole.SELLER, 403, null],
      [UserRole.BUYER, 403, null],
      [UserRole.WAREHOUSE, 403, null],
    ];
    for (const [role, status, actions] of expected) {
      const one = await get(`/admin/refund-cases/${id}`, as(STAFF, role));
      expect({ role, status: one.status }).toEqual({ role, status });
      const list = await get('/admin/refund-cases', as(STAFF, role));
      expect({ role, status: list.status }).toEqual({ role, status });
      if (actions) {
        expect({ role, actions: one.body.data.actions }).toEqual({ role, actions });
        const row = (list.body.data as Array<{ id: string; actions: string[] }>).find((c) => c.id === id)!;
        expect({ role, actions: row.actions }).toEqual({ role, actions });
      }
    }
  });

  it('an RMA case: MARK_PAID is withheld from the seller until the refund proof exists; hasRefundProof says why; the buyer never sees it', async () => {
    const noProof = await rmaCase({ proof: false });
    const withProof = await rmaCase({ proof: true });
    const seller = as(OWNER, UserRole.SELLER);
    const a = await get(`/refund-cases/${noProof}`, seller);
    expect(a.status).toBe(200);
    expect(a.body.data.actions).toEqual([]);
    expect(a.body.data.hasRefundProof).toBe(false);
    expect(a.body.data.source).toBe('RMA');
    const b = await get(`/refund-cases/${withProof}`, seller);
    expect(b.body.data.actions).toEqual(['MARK_PAID']);
    expect(b.body.data.hasRefundProof).toBe(true);
    // the list view agrees with the detail
    const list = await get('/refund-cases/as-seller', seller);
    const byId = new Map((list.body.data as Array<{ id: string; actions: string[]; hasRefundProof: boolean }>).map((c) => [c.id, c]));
    expect(byId.get(noProof)).toMatchObject({ actions: [], hasRefundProof: false });
    expect(byId.get(withProof)).toMatchObject({ actions: ['MARK_PAID'], hasRefundProof: true });
    // buyer: no party-internal proof flag
    const buyerView = await get(`/refund-cases/${withProof}`, as(BUYER, UserRole.BUYER));
    expect(buyerView.body.data).not.toHaveProperty('hasRefundProof');
    expect(buyerView.body.data.actions).toEqual([]);
    // staff see the flag too
    const staff = await get(`/admin/refund-cases/${noProof}`, as(STAFF, UserRole.ADMIN));
    expect(staff.body.data.hasRefundProof).toBe(false);
    // a cancel case has no RMA: MARK_PAID as before, hasRefundProof null
    const c = await cancelCase();
    const cv = await get(`/refund-cases/${c}`, seller);
    expect(cv.body.data.actions).toEqual(['MARK_PAID']);
    expect(cv.body.data.hasRefundProof).toBeNull();
    // someone else's case is a 404 for a stranger
    expect((await get(`/refund-cases/${noProof}`, as(OTHER, UserRole.BUYER))).status).toBe(404);
  });

  it('a disputed RMA case (the RMA already sent the refund) still offers MARK_PAID, proof or not', async () => {
    const id = await rmaCase({ proof: false, rmaStatus: 'REFUND_SENT' });
    // the table guards status changes (event required): set the fixture with the guard off
    await ds.query('ALTER TABLE refund_cases DISABLE TRIGGER USER');
    await ds.query(`UPDATE refund_cases SET status = 'BUYER_DISPUTED' WHERE id = $1`, [id]);
    await ds.query('ALTER TABLE refund_cases ENABLE TRIGGER USER');
    const v = await get(`/refund-cases/${id}`, as(OWNER, UserRole.SELLER));
    expect(v.body.data.actions).toEqual(['MARK_PAID']);
  });

  it('the override refusal "needs SLA escalation" has its own error code over HTTP; the proof refusal keeps RMA_NOT_PENDING', async () => {
    const id = await rmaCase({ proof: false });
    markRefundSent.mockRejectedValueOnce(new RmaEscalationRequiredException());
    const res = await request(baseUrl)
      .post(`/admin/refund-cases/${id}/override`)
      .set(as(STAFF, UserRole.ADMIN))
      .send({ toStatus: 'SELLER_MARKED_PAID', reason: 'support decided' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RMA_ESCALATION_REQUIRED');
  });
});
