/**
 * Key an IP for per-client rate limiting. IPv6 clients usually own a whole /64
 * (or more), so keying by the full address lets one machine rotate through
 * 2^64 addresses; use the /64 prefix. IPv4 and IPv4-mapped IPv6 use the
 * dotted address.
 */
export function ipBucket(ip: string | null | undefined): string {
  const raw = (ip ?? '').trim().toLowerCase();
  if (!raw) return 'unknown';
  const mapped = raw.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (!raw.includes(':')) return raw; // IPv4 (or unrecognised): as is
  const noZone = raw.split('%')[0];
  const [head, tail = null] = noZone.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const missing = 8 - headParts.length - tailParts.length;
  if (noZone.includes('::') ? missing < 0 : headParts.length !== 8) {
    return noZone; // malformed: keep as is (bounded by caller truncation)
  }
  const full = noZone.includes('::')
    ? [...headParts, ...Array(missing).fill('0'), ...tailParts]
    : headParts;
  const first4 = full.slice(0, 4).map((h) => (h || '0').replace(/^0+(?=.)/, ''));
  return `${first4.join(':')}::/64`;
}
