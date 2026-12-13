import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { IDEMPOTENT_KEY, IDEMPOTENT_OPTIONAL } from '../../../common/decorators/idempotent.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { IdempotencyInterceptor } from '../../../common/interceptors/idempotency.interceptor';
import { listenLoopback } from '../../../common/testing/loopback';
import { RedisService } from '../../../infra/redis/redis.service';
import { RmaController } from './rma.controller';
import { RmaService } from './rma.service';

/**
 * BUG-015: POST /rma/:id/refund-proof over HTTP with the real Idempotency interceptor and a real Redis.
 * With an Idempotency-Key the upload is stored once per key, even for 30 requests at the same moment; without a key the
 * route works as before (every upload is stored, the last one replaces the proof), so the web app needs no change.
 */
const RUN = Boolean(process.env.TEST_REDIS_URL);
(RUN ? describe : describe.skip)('refund proof upload, optional Idempotency-Key (HTTP + Redis)', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let url: string;
  let redis: RedisService;
  let stored = 0;
  const seller = randomUUID();
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4ea0000000049454e44ae426082', 'hex');

  beforeAll(async () => {
    redis = new RedisService({ getOrThrow: () => process.env.TEST_REDIS_URL as string } as never);
    await redis.raw.ping();
    const rma = {
      // stands for the storage write: slow enough that the 30 requests really overlap
      uploadRefundProof: async (_actor: string, _roles: string[], rmaId: string) => {
        stored += 1;
        await new Promise((r) => setTimeout(r, 200));
        return { message: 'Refund transfer proof uploaded successfully', data: { id: rmaId, upload: stored } };
      },
    };
    const mod = await Test.createTestingModule({
      controllers: [RmaController],
      providers: [{ provide: RmaService, useValue: rma }, { provide: RedisService, useValue: redis }, Reflector, IdempotencyInterceptor],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { user?: unknown } } }) => {
          ctx.switchToHttp().getRequest().user = { id: seller, roles: ['SELLER'] };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalInterceptors(app.get(IdempotencyInterceptor));
    await app.init();
    url = await listenLoopback(app);
  });
  afterAll(async () => {
    if (app) await app.close(); // also closes the Redis client (onModuleDestroy)
    else if (redis && redis.raw.status !== 'end') await redis.onModuleDestroy().catch(() => undefined);
  });
  beforeEach(() => {
    stored = 0;
  });

  const upload = (rmaId: string, key?: string) => {
    const r = request(url).post(`/rma/${rmaId}/refund-proof`);
    return (key ? r.set('Idempotency-Key', key) : r).attach('proof', PNG, 'proof.png');
  };

  it('the route is marked optional-idempotent', () => {
    expect(Reflect.getMetadata(IDEMPOTENT_KEY, RmaController.prototype.uploadRefundProof)).toBe(IDEMPOTENT_OPTIONAL);
  });

  it('30 uploads at once with the same key: stored once; the others are told it is in progress or get the same answer', async () => {
    const rmaId = randomUUID();
    const key = `proof-${randomUUID()}`;
    const res = await Promise.all(Array.from({ length: 30 }, () => upload(rmaId, key)));
    expect(stored).toBe(1);
    const codes = res.map((r) => r.status);
    expect(codes.filter((c) => c === 200)).not.toHaveLength(0);
    expect(codes.every((c) => c === 200 || c === 409)).toBe(true);
    for (const r of res.filter((x) => x.status === 200)) expect(r.body.data).toEqual({ id: rmaId, upload: 1 });
    // a retry after it finished replays the first answer and stores nothing
    const again = await upload(rmaId, key);
    expect({ status: again.status, data: again.body.data, stored }).toEqual({ status: 200, data: { id: rmaId, upload: 1 }, stored: 1 });
  });

  it('a new key is a new upload', async () => {
    const rmaId = randomUUID();
    await upload(rmaId, `proof-${randomUUID()}`);
    await upload(rmaId, `proof-${randomUUID()}`);
    expect(stored).toBe(2);
  });

  it('without a key it works as before: every upload is stored', async () => {
    const rmaId = randomUUID();
    const res = await Promise.all([upload(rmaId), upload(rmaId), upload(rmaId)]);
    expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(stored).toBe(3);
  });
});
