import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'idempotent';

/** Mark a handler to require Idempotency-Key and replay-safe caching. */
export const Idempotent = () => SetMetadata(IDEMPOTENT_KEY, true);

export const IDEMPOTENT_REDACT_KEY = 'idempotent:redact';

/**
 * Dot paths of the response body that must NOT be kept in the idempotency store (a one-time secret such as an invite token).
 * A replay of the same request returns the same body with those values set to null.
 */
export const IdempotentRedact = (...paths: string[]) => SetMetadata(IDEMPOTENT_REDACT_KEY, paths);
