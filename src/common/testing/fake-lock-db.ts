/**
 * Test helper: an in-memory "database" whose transactions honour
 * `lock: { mode: 'pessimistic_write' }` with a real per-row mutex and whose
 * reads yield to the event loop, so two concurrent transactions genuinely
 * interleave. A service that reads WITHOUT the lock sees stale data exactly
 * like it would on Postgres. Locks are reentrant within one transaction.
 * Excluded from the production build (nest-cli.json swc `ignore` and
 * tsconfig.build.json).
 */
type Row = Record<string, unknown>;
type EntityRef = { name: string } | string;

const keyOf = (entity: EntityRef, id: unknown) =>
  `${typeof entity === 'string' ? entity : entity.name}:${String(id)}`;

export class FakeLockDb {
  readonly rows = new Map<string, Row>();
  /** Every findOne call: entity name + lock mode (for lock-mode assertions). */
  readonly reads: Array<{ key: string; lock: string | null }> = [];
  /** Rows added through manager.insert (committed only if the tx commits). */
  readonly inserted: Array<{ entity: string; row: Row }> = [];
  private readonly tails = new Map<string, Promise<void>>();

  seed(entity: EntityRef, row: Row & { id: string }): void {
    this.rows.set(keyOf(entity, row.id), { ...row });
  }

  get<T = Row>(entity: EntityRef, id: string): T {
    return { ...this.rows.get(keyOf(entity, id)) } as T;
  }

  /** Plain (non-transactional) read, e.g. a repository `findById`. */
  async read<T = Row>(entity: EntityRef, id: string): Promise<T | null> {
    await tick();
    const row = this.rows.get(keyOf(entity, id));
    return row ? ({ ...row } as T) : null;
  }

  async transaction<T>(fn: (manager: FakeManager) => Promise<T>): Promise<T> {
    const held: Array<() => void> = [];
    const heldKeys = new Set<string>();
    const pending = new Map<string, Row>();
    const pendingInserts: Array<{ entity: string; row: Row }> = [];
    const manager: FakeManager = {
      findOne: async (entity, opts) => {
        const id = (opts.where as { id: unknown }).id;
        const key = keyOf(entity, id);
        const mode = opts.lock?.mode ?? null;
        this.reads.push({ key, lock: mode });
        if (mode === 'pessimistic_write') {
          // reentrant: a second lock on the same row in one tx is a no-op
          if (!heldKeys.has(key)) {
            await this.acquire(key, held);
            heldKeys.add(key);
          }
        }
        await tick();
        const row = pending.get(key) ?? this.rows.get(key);
        return row ? { ...row } : null;
      },
      insert: async (entity, row) => {
        const name = typeof entity === 'string' ? entity : entity.name;
        pendingInserts.push({ entity: name, row: { ...row } });
        await tick();
      },
      save: async (entity, row) => {
        const target = Array.isArray(row) ? row : [row];
        for (const r of target) {
          pending.set(keyOf(entity, (r as { id: unknown }).id), { ...r });
        }
        await tick();
        return row;
      },
    };
    try {
      const result = await fn(manager);
      for (const [k, v] of pending) this.rows.set(k, v);
      this.inserted.push(...pendingInserts);
      return result;
    } finally {
      for (const release of held) release();
    }
  }

  private async acquire(key: string, held: Array<() => void>): Promise<void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(
      key,
      prev.then(() => mine),
    );
    await prev;
    held.push(release);
  }
}

export interface FakeManager {
  findOne: (
    entity: EntityRef,
    opts: { where: Row; lock?: { mode: string } },
  ) => Promise<Row | null>;
  save: (entity: EntityRef, row: Row | Row[]) => Promise<Row | Row[]>;
  insert: (entity: EntityRef, row: Row) => Promise<void>;
}

export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
