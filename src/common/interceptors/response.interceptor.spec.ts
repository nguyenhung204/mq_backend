import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of, lastValueFrom } from 'rxjs';
import { ResponseInterceptor } from './response.interceptor';

describe('ResponseInterceptor', () => {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(undefined),
  };

  const createContext = (statusCode = 200): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getResponse: () => ({ statusCode }),
        getRequest: () => ({ originalUrl: '/api/v1/orders' }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    }) as unknown as ExecutionContext;

  const run = async (body: unknown, statusCode = 200) => {
    const interceptor = new ResponseInterceptor(
      reflector as unknown as Reflector,
      {
        signPrivateUrlsIn: async <T>(value: T) => value,
      } as never,
    );
    const next: CallHandler = { handle: () => of(body) };
    return lastValueFrom(interceptor.intercept(createContext(statusCode), next));
  };

  it('wraps plain payload', async () => {
    await expect(run({ id: '1' })).resolves.toEqual({
      statusCode: 200,
      message: 'Success',
      data: { id: '1' },
    });
  });

  it('passes message payload through', async () => {
    await expect(
      run({ message: 'ok', data: { id: '1' } }),
    ).resolves.toEqual({
      statusCode: 200,
      message: 'ok',
      data: { id: '1' },
    });
  });

  it('flattens paginated { items, meta } into data + meta', async () => {
    await expect(
      run({
        message: 'Products retrieved successfully',
        data: {
          items: [{ id: 'p1' }, { id: 'p2' }],
          meta: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
        },
      }),
    ).resolves.toEqual({
      statusCode: 200,
      message: 'Products retrieved successfully',
      data: [{ id: 'p1' }, { id: 'p2' }],
      meta: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
    });
  });

  it('keeps explicit meta when already provided', async () => {
    await expect(
      run({
        message: 'ok',
        data: [{ id: '1' }],
        meta: { page: 2, pageSize: 10, total: 11, totalPages: 2 },
      }),
    ).resolves.toEqual({
      statusCode: 200,
      message: 'ok',
      data: [{ id: '1' }],
      meta: { page: 2, pageSize: 10, total: 11, totalPages: 2 },
    });
  });

  it('passes a per-request private-key policy to the signer (P4)', async () => {
    const signPrivateUrlsIn = jest.fn(
      async <T>(value: T, _canSign?: (key: string) => boolean) => value,
    );
    const interceptor = new ResponseInterceptor(
      reflector as unknown as Reflector,
      { signPrivateUrlsIn } as never,
    );
    const ctx = {
      switchToHttp: () => ({
        getResponse: () => ({ statusCode: 200 }),
        getRequest: () => ({ originalUrl: '/api/v1/shops/me', user: { id: 'u1' } }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext;
    await lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of({ id: '1' }) }),
    );
    const canSign = signPrivateUrlsIn.mock.calls[0][1] as (k: string) => boolean;
    expect(canSign('orders/o1/payment-proof/a.webp')).toBe(false);
    expect(canSign('shop-documents/u1/a.pdf')).toBe(true);
  });
});
