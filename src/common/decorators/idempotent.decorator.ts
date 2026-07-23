import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'idempotent';

/** Mark a handler to require Idempotency-Key and replay-safe caching. */
export const Idempotent = () => SetMetadata(IDEMPOTENT_KEY, true);
