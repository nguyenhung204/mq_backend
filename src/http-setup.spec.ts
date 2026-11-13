import * as fs from 'fs';
import * as path from 'path';
import { stripComments } from './common/testing/strip-comments';
import { configureHttp } from './http-setup';

function fakeApp() {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const rec = (fn: string) => (...args: unknown[]) => void calls.push({ fn, args });
  return {
    calls,
    app: {
      use: rec('use'),
      setGlobalPrefix: rec('setGlobalPrefix'),
      enableCors: rec('enableCors'),
      useGlobalPipes: rec('useGlobalPipes'),
    },
  };
}

const ORIGINS = ['https://shop.example.com'];
const logger = { warn: jest.fn() };

describe('configureHttp wiring (N11, B35, N69, N70)', () => {
  it('registers cookieParser, prefix, CORS, the CSRF check and the pipe in that order with the real options', () => {
    const { app, calls } = fakeApp();
    configureHttp(app as never, { corsOrigins: ORIGINS, nodeEnv: 'production', csrfEnv: undefined, logger });
    expect(calls.map((c) => c.fn)).toEqual(['use', 'setGlobalPrefix', 'enableCors', 'use', 'useGlobalPipes']);
    expect(calls[1].args).toEqual(['api/v1']);
    expect(calls[2].args).toEqual([{ origin: ORIGINS, credentials: true }]);
  });

  it('the registered CSRF middleware enforces with the CORS origins it was given (production default)', () => {
    const { app, calls } = fakeApp();
    configureHttp(app as never, { corsOrigins: ORIGINS, nodeEnv: 'production', csrfEnv: undefined, logger });
    const mw = calls[3].args[0] as (...a: unknown[]) => void;
    const mk = (origin: string) => ({ method: 'POST', headers: { origin }, cookies: { access_token: 'j' }, originalUrl: '/x' });
    const json = jest.fn();
    const res = { status: jest.fn().mockReturnValue({ json }) };
    const next = jest.fn();
    mw(mk('https://evil.com'), res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    mw(mk('https://shop.example.com'), res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('honours the env switch (off) and the node env (development default off)', () => {
    for (const [csrfEnv, nodeEnv] of [['false', 'production'], [undefined, 'development']] as const) {
      const { app, calls } = fakeApp();
      configureHttp(app as never, { corsOrigins: ORIGINS, nodeEnv, csrfEnv, logger });
      expect(calls.map((c) => c.fn)).toEqual(['use', 'setGlobalPrefix', 'enableCors', 'useGlobalPipes']);
    }
  });

  it('log mode registers the check but lets a foreign origin through', () => {
    const { app, calls } = fakeApp();
    configureHttp(app as never, { corsOrigins: ORIGINS, nodeEnv: 'production', csrfEnv: 'log', logger });
    const mw = calls[3].args[0] as (...a: unknown[]) => void;
    const next = jest.fn();
    mw({ method: 'POST', headers: { origin: 'https://evil.com' }, cookies: { access_token: 'j' }, originalUrl: '/x' }, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  describe('main.ts really calls it (comments and dead branches do not count)', () => {
    const src = stripComments(fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8'));
    it('calls configureHttp as an unconditional top-level statement after trust-proxy and before listen', () => {
      expect(src).toMatch(/^ {2}configureHttp\(app, \{/m);
      expect(src).not.toMatch(/if \([^)]*\)\s*\{?\s*configureHttp/);
      expect(src.indexOf('configureHttp(')).toBeGreaterThan(src.indexOf('applyTrustProxy('));
      expect(src.indexOf('app.listen(')).toBeGreaterThan(src.indexOf('configureHttp('));
    });
    it('passes the real inputs (cors origins from config, node env, CSRF_ORIGIN_CHECK, logger)', () => {
      expect(src).toContain("corsOrigins: config.get<string[]>('corsOrigins') ?? []");
      expect(src).toContain("nodeEnv: config.get<string>('nodeEnv')");
      expect(src).toContain('csrfEnv: process.env.CSRF_ORIGIN_CHECK');
      expect(src).toMatch(/configureHttp\(app, \{[\s\S]*logger,\s*\}\)/);
    });
  });
});
