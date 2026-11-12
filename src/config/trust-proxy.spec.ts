import { applyTrustProxy, parseTrustProxy, trustProxyWarning } from './trust-proxy';

describe('parseTrustProxy (N5)', () => {
  it.each([undefined, '', ' ', 'false', 'FALSE', '0'])('%p -> false', (v) => {
    expect(parseTrustProxy(v)).toBe(false);
  });
  it.each([
    ['1', 1],
    [' 2 ', 2],
  ])('%p -> %p hops', (v, n) => {
    expect(parseTrustProxy(v)).toBe(n);
  });
  it.each(['true', '-1', '1.5', 'loopback', '100'])('rejects %p', (v) => {
    expect(() => parseTrustProxy(v)).toThrow(/TRUST_PROXY/);
  });
});

describe('trustProxyWarning (R2-02)', () => {
  it('warns only in production with TRUST_PROXY unset/false', () => {
    expect(trustProxyWarning('production', false)).toMatch(/TRUST_PROXY/);
    expect(trustProxyWarning('production', 1)).toBeNull();
    expect(trustProxyWarning('development', false)).toBeNull();
    expect(trustProxyWarning(undefined, false)).toBeNull();
  });
});

describe('applyTrustProxy (bootstrap wiring, R49/R50)', () => {
  const mk = () => ({ app: { set: jest.fn() }, logger: { warn: jest.fn() } });

  it('production without TRUST_PROXY: sets false and logs the warning', () => {
    const { app, logger } = mk();
    expect(applyTrustProxy(app, undefined, 'production', logger)).toBe(false);
    expect(app.set).toHaveBeenCalledWith('trust proxy', false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/TRUST_PROXY/));
  });

  it('production with hops: sets the number, no warning', () => {
    const { app, logger } = mk();
    expect(applyTrustProxy(app, '1', 'production', logger)).toBe(1);
    expect(app.set).toHaveBeenCalledWith('trust proxy', 1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('development without TRUST_PROXY: no warning; invalid value throws before any set', () => {
    const { app, logger } = mk();
    applyTrustProxy(app, undefined, 'development', logger);
    expect(logger.warn).not.toHaveBeenCalled();
    const b = mk();
    expect(() => applyTrustProxy(b.app, 'true', 'production', b.logger)).toThrow(/TRUST_PROXY/);
    expect(b.app.set).not.toHaveBeenCalled();
  });
});
