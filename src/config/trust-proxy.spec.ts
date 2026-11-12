import { parseTrustProxy } from './trust-proxy';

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
