/**
 * N5: Express `trust proxy` setting from env TRUST_PROXY.
 *
 * Behind a reverse proxy every client appears as the proxy IP, so the
 * throttler (login 5/min) shares one bucket site-wide and audit logs record
 * the proxy. Trusting X-Forwarded-For blindly would instead let any client
 * spoof its IP, so the default is `false` and the operator sets the number of
 * proxy hops (e.g. 1 for a single nginx/ALB in front).
 *
 * Accepted: unset / "" / "false" / "0" -> false; positive integer -> hops.
 * Anything else (including "true") is rejected loudly: `true` trusts the
 * left-most (client-supplied) address.
 */
export function parseTrustProxy(raw: string | undefined): number | false {
  const v = raw?.trim().toLowerCase();
  if (!v || v === 'false' || v === '0') return false;
  if (/^\d{1,2}$/.test(v)) return Number(v);
  throw new Error(
    `TRUST_PROXY must be "false" or a number of proxy hops (1-99), got "${raw}"`,
  );
}

/**
 * R2-02: in production a reverse proxy is the norm. With TRUST_PROXY unset
 * `req.ip` is the proxy for every client, so the login throttler is one global
 * bucket and the per-(email, IP) OTP lock collapses into a per-email lock.
 * Returns the startup warning, or null when nothing needs saying.
 */
export function trustProxyWarning(
  nodeEnv: string | undefined,
  trustProxy: number | false,
): string | null {
  if (nodeEnv !== 'production' || trustProxy !== false) return null;
  return (
    'TRUST_PROXY is unset/false in production: req.ip is the socket address. ' +
    'Behind a reverse proxy every client shares one IP (global login throttle, ' +
    'per-email OTP lock, proxy IP in audit logs). Set TRUST_PROXY=<number of proxy hops>.'
  );
}

/**
 * Bootstrap wiring (testable): parse TRUST_PROXY, apply it to the Express app
 * and log the production warning. Returns the applied value.
 */
export function applyTrustProxy(
  app: { set: (key: string, value: unknown) => unknown },
  rawEnv: string | undefined,
  nodeEnv: string | undefined,
  logger: { warn: (msg: string) => void },
): number | false {
  const trustProxy = parseTrustProxy(rawEnv);
  app.set('trust proxy', trustProxy);
  const warning = trustProxyWarning(nodeEnv, trustProxy);
  if (warning) logger.warn(warning);
  return trustProxy;
}
