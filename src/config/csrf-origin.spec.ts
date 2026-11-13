import {
  createCsrfOriginMiddleware,
  isRequestOriginAllowed,
  parseCsrfOriginCheck,
} from './csrf-origin';

const ALLOWED = ['https://shop.example.com', 'https://admin.example.com/'];
const req = (
  method: string,
  headers: Record<string, string> = {},
  cookies: Record<string, string> = { access_token: 'jwt' },
) => ({ method, headers, cookies }) as never;

describe('CSRF origin check (N11)', () => {
  it('parses the env flag: default on in production only', () => {
    expect(parseCsrfOriginCheck(undefined, 'production')).toBe(true);
    expect(parseCsrfOriginCheck(undefined, 'development')).toBe(false);
    expect(parseCsrfOriginCheck('', 'production')).toBe(true);
    expect(parseCsrfOriginCheck('false', 'production')).toBe(false);
    expect(parseCsrfOriginCheck('true', 'development')).toBe(true);
  });

  it('allows safe methods and requests without auth cookies (bearer clients)', () => {
    expect(isRequestOriginAllowed(req('GET', { origin: 'https://evil.com' }), ALLOWED)).toBe(true);
    expect(isRequestOriginAllowed(req('POST', { origin: 'https://evil.com' }, {}), ALLOWED)).toBe(true);
    expect(
      isRequestOriginAllowed(
        req('POST', { authorization: 'Bearer x' }, {}),
        ALLOWED,
      ),
    ).toBe(true);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '%s with auth cookie: allowed origin passes, foreign origin is blocked',
    (m) => {
      expect(isRequestOriginAllowed(req(m, { origin: 'https://shop.example.com' }), ALLOWED)).toBe(true);
      expect(isRequestOriginAllowed(req(m, { origin: 'https://admin.example.com' }), ALLOWED)).toBe(true);
      expect(isRequestOriginAllowed(req(m, { origin: 'https://evil.example.com' }), ALLOWED)).toBe(false);
      expect(isRequestOriginAllowed(req(m, { origin: 'https://shop.example.com.evil.com' }), ALLOWED)).toBe(false);
    },
  );

  it('refresh-token-only cookie is also protected', () => {
    expect(
      isRequestOriginAllowed(req('POST', { origin: 'https://evil.com' }, { refresh_token: 'r' }), ALLOWED),
    ).toBe(false);
  });

  it('falls back to Referer when Origin is absent; neither or "null" is blocked', () => {
    expect(isRequestOriginAllowed(req('POST', { referer: 'https://shop.example.com/cart?x=1' }), ALLOWED)).toBe(true);
    expect(isRequestOriginAllowed(req('POST', { referer: 'https://evil.com/x' }), ALLOWED)).toBe(false);
    expect(isRequestOriginAllowed(req('POST', {}), ALLOWED)).toBe(false);
    expect(isRequestOriginAllowed(req('POST', { origin: 'null' }), ALLOWED)).toBe(false);
    expect(isRequestOriginAllowed(req('POST', { origin: 'garbage' }), ALLOWED)).toBe(false);
  });

  it('same-origin requests (Swagger UI on the API host) pass', () => {
    expect(
      isRequestOriginAllowed(
        req('POST', { origin: 'https://api.example.com', host: 'api.example.com' }),
        ALLOWED,
      ),
    ).toBe(true);
  });

  it('middleware answers 403 CSRF_ORIGIN_REJECTED and does not call next', () => {
    const json = jest.fn();
    const res = { status: jest.fn().mockReturnValue({ json }) };
    const next = jest.fn();
    const onReject = jest.fn();
    createCsrfOriginMiddleware(ALLOWED, onReject)(
      req('POST', { origin: 'https://evil.com' }),
      res as never,
      next,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ data: { code: 'CSRF_ORIGIN_REJECTED' } }),
    );
    expect(next).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenCalled();

    createCsrfOriginMiddleware(ALLOWED)(
      req('POST', { origin: 'https://shop.example.com' }),
      res as never,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
