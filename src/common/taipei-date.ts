/**
 * Asia/Taipei calendar helpers. Taipei is UTC+8 all year (no DST), so a fixed
 * shift is exact. Used by the daily jobs that are defined on the Taipei day.
 */
const TAIPEI_OFFSET_MS = 8 * 3600_000;

/** YYYY-MM-DD of `now` on the Asia/Taipei calendar. */
export function taipeiDateString(now: Date): string {
  return new Date(now.getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant at which the Taipei calendar day containing `now` began (00:00 Taipei). */
export function taipeiDayStart(now: Date): Date {
  const local = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const midnightLocal = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  return new Date(midnightLocal - TAIPEI_OFFSET_MS);
}
