import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of, throwError } from 'rxjs';
import { lastValueFrom } from 'rxjs';
import { IDEMPOTENT_KEY, IDEMPOTENT_OPTIONAL } from '../decorators/idempotent.decorator';
import {
  IdempotencyKeyRequiredException,
  IdempotencyKeyReuseMismatchException,
  IdempotencyRequestInProgressException,
} from '../errors/domain.exceptions';
import { hashRequestBody } from '../idempotency/hash-request-body';
import { IdempotencyInterceptor } from './idempotency.interceptor';

describe('IdempotencyInterceptor', () => {
  const reflector = {
    getAllAndOverride: jest.fn(),
  };
  const redis = {
    getJson: jest.fn(),
    setNxJson: jest.fn(),
    setJson: jest.fn(),
    del: jest.fn(),
  };

  const interceptor = new IdempotencyInterceptor(
    reflector as unknown as Reflector,
    redis as never,
  );

  const body = {
    items: [{ variantId: 'v1', quantity: 1 }],
    paymentMethod: 'MOCK',
  };
  const bodyHash = hashRequestBody(body);

  let responseStatus: jest.Mock;
  let context: ExecutionContext;
  let next: CallHandler;

  beforeEach(() => {
    jest.clearAllMocks();
    reflector.getAllAndOverride.mockImplementation((key: string) =>
      key === IDEMPOTENT_KEY ? true : undefined,
    );
    responseStatus = jest.fn();
    context = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          originalUrl: '/api/v1/orders/checkout',
          url: '/api/v1/orders/checkout',
          headers: { 'idempotency-key': 'key-1' },
          user: { id: 'user-1' },
          body,
        }),
        getResponse: () => ({
          status: responseStatus,
          statusCode: 201,
        }),
      }),
    } as never;
    next = {
      handle: jest.fn(() => of({ message: 'ok', data: { id: 'order-1' } })),
    };
  });

  it('passes through when route is not @Idempotent', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    await lastValueFrom(interceptor.intercept(context, next));
    expect(next.handle).toHaveBeenCalled();
    expect(redis.getJson).not.toHaveBeenCalled();
  });

  it('requires Idempotency-Key header', () => {
    context = {
      ...context,
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          originalUrl: '/api/v1/orders/checkout',
          headers: {},
          user: { id: 'user-1' },
          body,
        }),
        getResponse: () => ({ status: responseStatus, statusCode: 201 }),
      }),
    } as never;

    expect(() => interceptor.intercept(context, next)).toThrow(
      IdempotencyKeyRequiredException,
    );
  });

  describe('optional key (BUG-015)', () => {
    const withHeaders = (headers: Record<string, string>) =>
      ({
        ...context,
        switchToHttp: () => ({
          getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/rma/r1/refund-proof', headers, user: { id: 'user-1' } }),
          getResponse: () => ({ status: responseStatus, statusCode: 200 }),
        }),
      }) as never;
    beforeEach(() => {
      reflector.getAllAndOverride.mockImplementation((key: string) => (key === IDEMPOTENT_KEY ? IDEMPOTENT_OPTIONAL : undefined));
    });

    it('runs as before without the header (no Redis)', async () => {
      await lastValueFrom(interceptor.intercept(withHeaders({}), next));
      expect(next.handle).toHaveBeenCalledTimes(1);
      expect(redis.getJson).not.toHaveBeenCalled();
    });

    it('with the header: runs once, a second request with the same key replays', async () => {
      redis.getJson.mockResolvedValueOnce(null);
      redis.setNxJson.mockResolvedValue(true);
      redis.setJson.mockResolvedValue(undefined);
      await lastValueFrom(interceptor.intercept(withHeaders({ 'idempotency-key': 'proof-1' }), next));
      redis.getJson.mockResolvedValueOnce({ status: 'completed', bodyHash: hashRequestBody(undefined), statusCode: 200, body: { ok: 1 } });
      expect(await lastValueFrom(interceptor.intercept(withHeaders({ 'idempotency-key': 'proof-1' }), next))).toEqual({ ok: 1 });
      expect(next.handle).toHaveBeenCalledTimes(1);
    });

    it('a malformed key is still refused', () => {
      expect(() => interceptor.intercept(withHeaders({ 'idempotency-key': ' ' }), next)).toThrow(IdempotencyKeyRequiredException);
    });
  });

  it('executes once and caches completed response', async () => {
    redis.getJson.mockResolvedValue(null);
    redis.setNxJson.mockResolvedValue(true);
    redis.setJson.mockResolvedValue(undefined);

    const result = await lastValueFrom(interceptor.intercept(context, next));

    expect(result).toEqual({ message: 'ok', data: { id: 'order-1' } });
    expect(next.handle).toHaveBeenCalledTimes(1);
    expect(redis.setNxJson).toHaveBeenCalledWith(
      expect.stringContaining('idempotency:user-1:POST:/api/v1/orders/checkout:key-1'),
      { status: 'in_progress', bodyHash },
      24 * 60 * 60,
    );
    expect(redis.setJson).toHaveBeenCalledWith(
      expect.any(String),
      {
        status: 'completed',
        bodyHash,
        statusCode: 201,
        body: { message: 'ok', data: { id: 'order-1' } },
      },
      24 * 60 * 60,
    );
  });

  it('replays completed response without calling handler', async () => {
    const cachedBody = {
      statusCode: 201,
      message: 'Order placed successfully',
      data: { id: 'order-1' },
    };
    redis.getJson.mockResolvedValue({
      status: 'completed',
      bodyHash,
      statusCode: 201,
      body: cachedBody,
    });

    const result = await lastValueFrom(interceptor.intercept(context, next));

    expect(result).toEqual(cachedBody);
    expect(responseStatus).toHaveBeenCalledWith(201);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('rejects same key with different body', async () => {
    redis.getJson.mockResolvedValue({
      status: 'completed',
      bodyHash: 'other-hash',
      statusCode: 201,
      body: {},
    });

    await expect(
      lastValueFrom(interceptor.intercept(context, next)),
    ).rejects.toBeInstanceOf(IdempotencyKeyReuseMismatchException);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('rejects when key is in progress', async () => {
    redis.getJson.mockResolvedValue({
      status: 'in_progress',
      bodyHash,
    });

    await expect(
      lastValueFrom(interceptor.intercept(context, next)),
    ).rejects.toBeInstanceOf(IdempotencyRequestInProgressException);
  });

  it('releases lock when handler fails', async () => {
    redis.getJson.mockResolvedValue(null);
    redis.setNxJson.mockResolvedValue(true);
    redis.del.mockResolvedValue(undefined);
    next.handle = jest.fn(() => throwError(() => new Error('boom')));

    await expect(
      lastValueFrom(interceptor.intercept(context, next)),
    ).rejects.toThrow('boom');
    expect(redis.del).toHaveBeenCalled();
    expect(redis.setJson).not.toHaveBeenCalled();
  });
});
