import { ipBucket } from './ip-bucket';

describe('ipBucket (per-client rate-limit key)', () => {
  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['::ffff:203.0.113.9', '203.0.113.9'],
    [undefined, 'unknown'],
    ['', 'unknown'],
  ])('%p -> %p', (input, out) => {
    expect(ipBucket(input as string | undefined)).toBe(out);
  });

  it('collapses an IPv6 /64 to one bucket, whatever the interface id or notation', () => {
    const a = ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
    expect(a).toBe('2001:db8:1:2::/64');
    expect(ipBucket('2001:0db8:0001:0002:0000:0000:0000:0001')).toBe(a);
    expect(ipBucket('2001:db8:1:2::1')).toBe(a);
    expect(ipBucket('2001:DB8:1:2:ffff::')).toBe(a);
  });

  it('different /64 prefixes stay different, including compressed ones', () => {
    expect(ipBucket('2001:db8:1:3::1')).not.toBe(ipBucket('2001:db8:1:2::1'));
    expect(ipBucket('::1')).toBe('0:0:0:0::/64');
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });
});
