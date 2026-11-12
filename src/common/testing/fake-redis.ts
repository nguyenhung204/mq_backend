/**
 * Test helper: in-memory Redis subset used by the attempt limiter and OTP
 * specs. Tracks TTLs so tests can assert them. `multi()` runs its queued
 * commands as one unit (like Redis MULTI/EXEC).
 */
export function fakeRedis(opts?: { failOn?: string[] }) {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();
  const failOn = new Set(opts?.failOn ?? []);
  const guard = (op: string) => {
    if (failOn.has(op)) throw new Error(`fake redis: ${op} failed`);
  };
  const incr = (k: string) => {
    const n = Number(store.get(k) ?? 0) + 1;
    store.set(k, String(n));
    return n;
  };
  const del = (k: string) => {
    store.delete(k);
    ttl.delete(k);
  };
  const api = {
    store,
    ttl,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, t: number) => {
      guard('set');
      store.set(k, v);
      ttl.set(k, t);
    },
    del: async (...ks: string[]) => ks.forEach(del),
    expire: async (k: string, t: number) => {
      guard('expire');
      if (store.has(k)) ttl.set(k, t);
    },
    getJson: async (k: string) =>
      store.has(k) ? JSON.parse(store.get(k)!) : null,
    setJson: async (k: string, v: unknown, t?: number) => {
      store.set(k, JSON.stringify(v));
      if (t) ttl.set(k, t);
    },
    raw: {
      ttl: async (k: string) => (!store.has(k) ? -2 : (ttl.get(k) ?? -1)),
      incr: async (k: string) => {
        guard('incr');
        return incr(k);
      },
      multi: () => {
        const ops: Array<() => unknown> = [];
        const chain = {
          set: (k: string, v: string, _ex: string, t: number, nx: string) => {
            ops.push(() => {
              if (nx === 'NX' && store.has(k)) return null;
              store.set(k, v);
              ttl.set(k, t);
              return 'OK';
            });
            return chain;
          },
          incr: (k: string) => {
            ops.push(() => incr(k));
            return chain;
          },
          ttl: (k: string) => {
            ops.push(() => (!store.has(k) ? -2 : (ttl.get(k) ?? -1)));
            return chain;
          },
          exec: async () => {
            guard('exec');
            return ops.map((o) => [null, o()]);
          },
        };
        return chain;
      },
    },
  };
  return api;
}
