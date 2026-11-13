import {
  applyCsrfOriginCheck,
  parseCsrfMode,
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

  it('B31: there is no same-host shortcut: an unlisted origin is rejected even if Host matches it', () => {
    expect(
      isRequestOriginAllowed(
        req('POST', { origin: 'https://api.example.com', host: 'api.example.com' }),
        ALLOWED,
      ),
    ).toBe(false);
    expect(
      isRequestOriginAllowed(
        req('POST', { origin: 'https://api.example.com', host: 'api.example.com' }),
        [...ALLOWED, 'https://api.example.com'],
      ),
    ).toBe(true);
  });

  it('F9: an empty or blank Origin is treated as missing (Referer is the only fallback)', () => {
    expect(isRequestOriginAllowed(req('POST', { origin: '' }), ALLOWED)).toBe(false);
    expect(isRequestOriginAllowed(req('POST', { origin: '   ' }), ALLOWED)).toBe(false);
    expect(
      isRequestOriginAllowed(req('POST', { origin: '', referer: 'https://shop.example.com/x' }), ALLOWED),
    ).toBe(true);
    expect(
      isRequestOriginAllowed(req('POST', { origin: '', referer: 'https://evil.com/x' }), ALLOWED),
    ).toBe(false);
  });

  describe('applyCsrfOriginCheck wiring', () => {
    it('log-only mode: logs the would-be rejection (path only) and lets the request through', () => {
      expect(parseCsrfMode('log', 'production')).toBe('log');
      expect(parseCsrfMode(' LOG ', 'development')).toBe('log');
      expect(parseCsrfMode('true', 'development')).toBe('enforce');
      expect(parseCsrfMode('false', 'production')).toBe('off');
      expect(parseCsrfMode(undefined, 'production')).toBe('enforce');
      const use = jest.fn();
      const logger = { warn: jest.fn() };
      expect(applyCsrfOriginCheck({ use }, 'log', 'production', ALLOWED, logger)).toBe(true);
      const mw = use.mock.calls[0][0] as (...a: unknown[]) => void;
      const res = { status: jest.fn() };
      const next = jest.fn();
      mw(
        { method: 'POST', headers: { origin: 'https://evil.com' }, cookies: { access_token: 'j' }, originalUrl: '/api/v1/x?token=SECRET' },
        res,
        next,
      );
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
      const logged = JSON.stringify(logger.warn.mock.calls);
      expect(logged).toContain('log-only');
      expect(logged).toContain('/api/v1/x');
      expect(logged).not.toContain('SECRET');
      // an allowed origin is not logged at all
      logger.warn.mockClear();
      mw({ method: 'POST', headers: { origin: 'https://shop.example.com' }, cookies: { access_token: 'j' } }, res, next);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('registers the middleware when on, and not when off', () => {
      const use = jest.fn();
      const logger = { warn: jest.fn() };
      expect(applyCsrfOriginCheck({ use }, undefined, 'production', ALLOWED, logger)).toBe(true);
      expect(use).toHaveBeenCalledTimes(1);
      expect(applyCsrfOriginCheck({ use }, 'false', 'production', ALLOWED, logger)).toBe(false);
      expect(applyCsrfOriginCheck({ use }, undefined, 'development', ALLOWED, logger)).toBe(false);
      expect(use).toHaveBeenCalledTimes(1);
    });

    it('the registered middleware blocks and logs the path without the query string', () => {
      const use = jest.fn();
      const logger = { warn: jest.fn() };
      applyCsrfOriginCheck({ use }, 'true', 'development', ALLOWED, logger);
      const mw = use.mock.calls[0][0] as (...a: unknown[]) => void;
      const json = jest.fn();
      const res = { status: jest.fn().mockReturnValue({ json }) };
      const next = jest.fn();
      mw(
        { method: "POST", headers: { origin: "https://evil.com" }, cookies: { access_token: "j" }, originalUrl: '/api/v1/x?token=SECRET&a=1' },
        res,
        next,
      );
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      const logged = JSON.stringify(logger.warn.mock.calls);
      expect(logged).toContain('/api/v1/x');
      expect(logged).not.toContain('SECRET');
    });

    it('B35: main.ts calls applyCsrfOriginCheck after cookieParser and before listen', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const src = (require('fs') as typeof import('fs')).readFileSync(
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        (require('path') as typeof import('path')).join(__dirname, '..', 'main.ts'),
        'utf8',
      );
      const cookie = src.indexOf('app.use(cookieParser())');
      const csrf = src.indexOf('applyCsrfOriginCheck(');
      const listen = src.indexOf('app.listen(');
      expect(cookie).toBeGreaterThan(-1);
      expect(csrf).toBeGreaterThan(cookie);
      expect(listen).toBeGreaterThan(csrf);
    });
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
