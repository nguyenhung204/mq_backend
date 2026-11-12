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
