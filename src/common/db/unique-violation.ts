type PgErrorLike = {
  code?: string;
  table?: string;
  detail?: string;
  driverError?: { code?: string; table?: string; detail?: string };
};

/**
 * True when `err` is a Postgres unique violation (23505) raised by `table`
 * on exactly `column` (pg reports `Key (column)=(value) already exists.`).
 * Specific on purpose: a violation on `promo_code` or another table's `code`
 * must not be treated as a collision on this one.
 */
export function isUniqueViolationOn(
  err: unknown,
  table: string,
  column: string,
): boolean {
  const e = err as PgErrorLike | null;
  const src = e?.driverError ?? e;
  if (!src) return false;
  if ((src.code ?? e?.code) !== '23505') return false;
  if ((src.table ?? e?.table) !== table) return false;
  const detail = src.detail ?? e?.detail ?? '';
  return detail.startsWith(`Key (${column})=`);
}
