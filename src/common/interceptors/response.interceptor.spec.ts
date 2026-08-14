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
});
