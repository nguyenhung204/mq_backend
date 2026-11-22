/**
 * Asia/Taipei calendar helpers. Taipei is UTC+8 all year (no DST). Used by the daily jobs that are defined on
 * the Taipei day. C3a: a thin view of the TW RegionClock (same signatures, same results).
 */
import { TW_CLOCK } from '../modules/regions/region-clock';

/** YYYY-MM-DD of `now` on the Asia/Taipei calendar. */
export function taipeiDateString(now: Date): string {
  return TW_CLOCK.dateString(now);
}

/** The instant at which the Taipei calendar day containing `now` began (00:00 Taipei). */
export function taipeiDayStart(now: Date): Date {
  return TW_CLOCK.dayStart(now);
}
