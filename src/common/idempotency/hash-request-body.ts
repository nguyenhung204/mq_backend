import { createHash } from 'crypto';

/** Stable JSON stringify (sorted object keys) for request body hashing. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

export function hashRequestBody(body: unknown): string {
  return createHash('sha256').update(stableStringify(body ?? {})).digest('hex');
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortValue(record[key]);
    }
    return sorted;
  }
  return value;
}
