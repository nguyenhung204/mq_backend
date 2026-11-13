import { extractClientIp } from './request-context.interceptor';

describe('extractClientIp (SEC-P2-01)', () => {
  it('ignores a spoofed left-most X-Forwarded-For and uses req.ip', () => {
    const req = {
      headers: { 'x-forwarded-for': '6.6.6.6, 10.0.0.1' },
      ip: '203.0.113.9',
      socket: { remoteAddress: '10.0.0.1' },
    };
    expect(extractClientIp(req as never)).toBe('203.0.113.9');
  });

  it('a 200-char X-Forwarded-For can neither forge the IP nor overflow actor_ip', () => {
    const req = {
      headers: { 'x-forwarded-for': 'a'.repeat(200) },
      ip: '198.51.100.7',
      socket: { remoteAddress: '198.51.100.7' },
    };
    expect(extractClientIp(req as never)).toBe('198.51.100.7');
  });

  it('truncates an over-long req.ip to 64 chars', () => {
    const req = { headers: {}, ip: 'b'.repeat(200), socket: {} };
    expect(extractClientIp(req as never)).toHaveLength(64);
  });

  it('falls back to the socket address, then null', () => {
    expect(
      extractClientIp({ headers: {}, socket: { remoteAddress: '::1' } } as never),
    ).toBe('::1');
    expect(extractClientIp({ headers: {}, socket: {} } as never)).toBeNull();
  });
});
