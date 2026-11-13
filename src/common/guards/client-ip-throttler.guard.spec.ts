import { ClientIpThrottlerGuard } from './client-ip-throttler.guard';

describe('ClientIpThrottlerGuard tracker (N7)', () => {
  const tracker = (req: Record<string, unknown>) =>
    (ClientIpThrottlerGuard.prototype as any).getTracker.call({}, req) as Promise<string>;

  it('auth routes: IPv6 addresses of one /64 share a tracker, IPv4 is unchanged', async () => {
    const a = await tracker({ originalUrl: '/api/v1/auth/login', ip: '2001:db8:1:2::1' });
    const b = await tracker({ originalUrl: '/api/v1/auth/forgot-password/request-otp', ip: '2001:db8:1:2:aaaa::9' });
    expect(a).toBe(b);
    expect(await tracker({ originalUrl: '/api/v1/auth/login', ip: '203.0.113.9' })).toBe('203.0.113.9');
  });

  it('other routes keep the raw req.ip (global behaviour unchanged)', async () => {
    expect(await tracker({ originalUrl: '/api/v1/orders', ip: '2001:db8:1:2::1' })).toBe('2001:db8:1:2::1');
    expect(await tracker({ url: '/api/v1/wallet', ip: '2001:db8:1:2::2' })).toBe('2001:db8:1:2::2');
  });
});
