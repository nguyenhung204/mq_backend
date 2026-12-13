import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'idempotent';

/** Value of IDEMPOTENT_KEY on a route where the Idempotency-Key is honoured when sent and the route works as before without it. */
export const IDEMPOTENT_OPTIONAL = 'optional';

/**
 * Mark a handler to require Idempotency-Key and replay-safe caching. `{ optional: true }`: a request without the header
 * runs as before; one with it is run once per key (BUG-015, an existing route whose clients do not all send a key).
 */
export const Idempotent = (opts?: { optional?: boolean }) =>
  SetMetadata(IDEMPOTENT_KEY, opts?.optional ? IDEMPOTENT_OPTIONAL : true);

export const IDEMPOTENT_REDACT_KEY = 'idempotent:redact';

/**
 * Dot paths of the response body that must NOT be kept in the idempotency store (a one-time secret such as an invite token).
 * A replay of the same request returns the same body with those values set to null.
 */
export const IdempotentRedact = (...paths: string[]) => SetMetadata(IDEMPOTENT_REDACT_KEY, paths);
