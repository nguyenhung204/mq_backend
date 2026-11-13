/**
 * P4: decides which private storage keys (orders/, rma/, shop-documents/,
 * reports/, backups/) the response interceptor may presign for a request.
 *
 * A URL string stored in a seller-controlled field (e.g. shop.bankInfo.qrUrl)
 * must not turn any endpoint into a presigning oracle for another user's proof
 * or document. Keys are therefore signed only on the route families that
 * legitimately return them and, where the key embeds its owner's user id,
 * only for that owner (staff routes under /admin are not owner-restricted).
 */
const GLOBAL_PREFIX = /^\/api\/v1(?=\/|$)/;

const ROUTE_FAMILIES: Array<{ route: RegExp; prefixes: readonly string[] }> = [
  { route: /^\/(admin\/)?(orders|rma)(\/|$)/, prefixes: ['orders/', 'rma/'] },
  { route: /^\/(admin\/)?shops(\/|$)/, prefixes: ['shop-documents/'] },
  { route: /^\/finance\/reports(\/|$)/, prefixes: ['reports/'] },
  { route: /^\/admin\/backups(\/|$)/, prefixes: ['backups/'] },
];

/** Key shapes that embed the owning user id as the next path segment. */
const OWNER_SCOPED_PREFIXES = ['shop-documents/', 'reports/finance/'];

export function buildPrivateKeyPolicy(
  requestUrl: string | undefined,
  userId: string | undefined,
): (key: string) => boolean {
  const pathname = (requestUrl ?? '')
    .split('?')[0]
    .replace(GLOBAL_PREFIX, '');
  const isAdminRoute = pathname.startsWith('/admin/') || pathname === '/admin';
  const allowed = ROUTE_FAMILIES.filter((f) => f.route.test(pathname)).flatMap(
    (f) => f.prefixes,
  );

  return (key: string) => {
    if (key.includes('..')) return false;
    const prefix = allowed.find((p) => key.startsWith(p));
    if (!prefix) return false;
    if (isAdminRoute) return true;
    const ownerPrefix = OWNER_SCOPED_PREFIXES.find((p) => key.startsWith(p));
    if (!ownerPrefix) return true;
    return !!userId && key.slice(ownerPrefix.length).split('/')[0] === userId;
  };
}
