/** Header name (Express lowercases incoming headers). */
export const IDEMPOTENCY_HEADER = 'idempotency-key';

/** How long Redis keeps a completed/in-progress idempotency record. */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/** Max length for client-supplied Idempotency-Key. */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
