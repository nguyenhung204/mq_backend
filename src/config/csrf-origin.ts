import type { NextFunction, Request, Response } from 'express';
import { AUTH_COOKIE } from '../common/constants/auth-cookie';
import { ErrorCode } from '../common/errors/error-codes';

/**
 * N11: CSRF defence for cookie-authenticated requests.
 *
 * Auth cookies are SameSite=Lax and shared across sibling subdomains, so a
 * request from a sibling site can still carry them. For POST/PUT/PATCH/DELETE
 * that carry an auth cookie, the Origin (or, failing that, Referer) must be
 * one of CORS_ORIGINS exactly (there is no same-host shortcut: to use Swagger
 * UI with cookies in production, add the API origin to CORS_ORIGINS or use a
 * bearer token). Requests
 * without an auth cookie (bearer-token API clients, login, public forms) are
 * not subject to the check: a browser cannot attach a bearer header
 * cross-site.
 *
 * CSRF_ORIGIN_CHECK: "true"/"false"; default on in production, off elsewhere.
 */
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function parseCsrfOriginCheck(
  raw: string | undefined,
  nodeEnv: string | undefined,
): boolean {
  const v = raw?.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return nodeEnv === 'production';
}

export type CsrfMode = 'enforce' | 'log' | 'off';

/**
 * CSRF_ORIGIN_CHECK: true/1 = enforce, false/0 = off, "log" = log-only
 * (would-be rejections are logged with the path, nothing is blocked; use it
 * for one release before enforcing). Unset: enforce in production, else off.
 */
export function parseCsrfMode(raw: string | undefined, nodeEnv: string | undefined): CsrfMode {
  const v = raw?.trim().toLowerCase();
  if (v === 'log') return 'log';
  return parseCsrfOriginCheck(raw, nodeEnv) ? 'enforce' : 'off';
}

function originOf(value: string): string | null {
  try {
    const u = new URL(value);
    return u.origin === 'null' ? null : u.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isRequestOriginAllowed(
  req: Pick<Request, 'method' | 'headers' | 'cookies'>,
  allowedOrigins: readonly string[],
): boolean {
  if (!MUTATING.has(req.method.toUpperCase())) return true;
  const cookies = (req.cookies ?? {}) as Record<string, unknown>;
  const hasAuthCookie = Boolean(
    cookies[AUTH_COOKIE.accessToken] || cookies[AUTH_COOKIE.refreshToken],
  );
  if (!hasAuthCookie) return true;

  const allowed = new Set(
    allowedOrigins.map((o) => originOf(o) ?? o.toLowerCase()),
  );
  const header = (name: string): string | undefined => {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  // An empty Origin header is treated exactly like a missing one: browsers
  // never send it, so the only fallback is the Referer (by design).
  const origin = header('origin')?.trim();
  const candidate =
    origin
      ? originOf(origin)
      : (() => {
          const referer = header('referer');
          return referer ? originOf(referer) : null;
        })();
  if (!candidate) return false; // missing, "null" or malformed
  return allowed.has(candidate);
}

export function createCsrfOriginMiddleware(
  allowedOrigins: readonly string[],
  onReject?: (req: Request) => void,
  logOnly = false,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isRequestOriginAllowed(req, allowedOrigins)) {
      next();
      return;
    }
    onReject?.(req);
    if (logOnly) {
      next();
      return;
    }
    res.status(403).json({
      statusCode: 403,
      message: 'Cross-site request rejected',
      data: { code: ErrorCode.CSRF_ORIGIN_REJECTED },
    });
  };
}

/**
 * Registers the check on the Nest/Express app. A separate function so the
 * wiring is testable and main.ts cannot silently lose it.
 */
export function applyCsrfOriginCheck(
  app: { use: (mw: (req: Request, res: Response, next: NextFunction) => void) => unknown },
  rawEnv: string | undefined,
  nodeEnv: string | undefined,
  allowedOrigins: readonly string[],
  logger: { warn: (obj: object, msg: string) => void },
): boolean {
  const mode = parseCsrfMode(rawEnv, nodeEnv);
  if (mode === 'off') return false;
  app.use(
    createCsrfOriginMiddleware(allowedOrigins, (req) =>
      logger.warn(
        {
          mode,
          method: req.method,
          // path only: a query string can carry tokens
          path: (req.originalUrl ?? req.url ?? '').split('?')[0],
          origin: req.headers.origin,
        },
        mode === 'log'
          ? 'CSRF origin check (log-only) would reject a cookie-authenticated request'
          : 'CSRF origin check rejected a cookie-authenticated request',
      ),
      mode === 'log',
    ),
  );
  return true;
}
