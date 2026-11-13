/**
 * Deterministic wait for specs: yields to the microtask queue (no timers, no
 * wall clock, so it behaves the same under CPU load and with fake timers)
 * until `cond` holds. A hard cap turns a missed condition into a clear error
 * instead of a hung test.
 */
export async function until(cond: () => boolean, label: string, maxTicks = 5000): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (cond()) return;
    await Promise.resolve();
  }
  throw new Error(`until: condition not reached after ${maxTicks} ticks: ${label}`);
}
