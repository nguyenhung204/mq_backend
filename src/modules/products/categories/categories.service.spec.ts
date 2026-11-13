import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import {
  CategoryNotFoundException,
  CategoryParentCycleException,
} from '../../../common/errors/domain.exceptions';
import { CategoriesRepository } from './categories.repository';
import { CategoriesService } from './categories.service';

/** In-memory tree + fake manager so the repository's real cycle logic runs. */
function makeRepo(parents: Record<string, string | null>) {
  const rows = new Map(
    Object.entries(parents).map(([id, parentId]) => [id, { id, parentId, name: id, nameVi: id, nameTw: null, slug: id }]),
  );
  const query = jest.fn(async (sql: string, params?: string[]) => {
    if (sql.includes('AS hops')) {
      // upward walk, capped like the CTE (cycle-safe)
      const out: string[] = [];
      let cur: string | null = params![0];
      for (let hops = 0; hops < 1000 && cur && rows.has(cur); hops += 1) {
        out.push(cur);
        cur = rows.get(cur)!.parentId;
      }
      return out.map((id) => ({ id }));
    }
    if (sql.includes('RECURSIVE')) {
      // depth-capped downward walk like the CTE (cycle-safe)
      const out = new Set<string>();
      let frontier = [params![0]];
      for (let depth = 0; depth < 1000 && frontier.length; depth += 1) {
        const next: string[] = [];
        for (const id of frontier) {
          if (rows.has(id) && !out.has(id)) {
            out.add(id);
            for (const r of rows.values()) if (r.parentId === id) next.push(r.id);
          }
        }
        frontier = next;
      }
      return [...out].map((id) => ({ id }));
    }
    return [];
  });
  const manager = {
    query,
    save: jest.fn(async (_e: unknown, c: { id: string; parentId: string | null }) => {
      rows.set(c.id, { ...rows.get(c.id)!, ...c });
      return c;
    }),
    transaction: undefined as unknown,
  };
  const orm = {
    manager: {
      ...manager,
      transaction: async (fn: (m: typeof manager) => Promise<unknown>) => fn(manager),
    },
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null),
    save: jest.fn(async (c: unknown) => c),
  };
  return { repo: new CategoriesRepository(orm as never), rows, manager, orm };
}

describe('CategoriesService parent cycles (P5)', () => {
  const audit = { info: jest.fn() };
  beforeEach(() => audit.info.mockReset());

  const setup = (tree: Record<string, string | null>) => {
    const f = makeRepo(tree);
    return { ...f, service: new CategoriesService(f.repo, audit as never) };
  };

  it('rejects making a category its own parent', async () => {
    const { service } = setup({ a: null });
    await expect(service.update('u', 'a', { parentId: 'a' })).rejects.toBeInstanceOf(
      CategoryParentCycleException,
    );
  });

  it('rejects a child as the new parent (a -> b -> c, move a under c)', async () => {
    const { service, rows } = setup({ a: null, b: 'a', c: 'b' });
    await expect(service.update('u', 'a', { parentId: 'c' })).rejects.toBeInstanceOf(
      CategoryParentCycleException,
    );
    expect(rows.get('a')!.parentId).toBeNull();
  });

  it('allows a valid move to a sibling subtree and to the root', async () => {
    const { service, rows } = setup({ a: null, b: 'a', x: null });
    await service.update('u', 'b', { parentId: 'x' });
    expect(rows.get('b')!.parentId).toBe('x');
    await service.update('u', 'b', { parentId: null });
    expect(rows.get('b')!.parentId).toBeNull();
  });

  it('takes the tree advisory lock before checking', async () => {
    const { service, manager } = setup({ a: null, b: null });
    await service.update('u', 'a', { parentId: 'b' });
    expect(manager.query.mock.calls[0][0]).toMatch(/pg_advisory_xact_lock/);
  });

  it('update without parentId does not re-parent', async () => {
    const { service, manager, orm } = setup({ a: null });
    await service.update('u', 'a', { name: 'New' });
    expect(manager.query).not.toHaveBeenCalled();
    expect(orm.save).toHaveBeenCalled();
  });

  it('still rejects an unknown parent', async () => {
    const { service } = setup({ a: null });
    await expect(service.update('u', 'a', { parentId: 'ghost' })).rejects.toBeInstanceOf(
      CategoryNotFoundException,
    );
  });

  it('the descendant CTE is depth-capped (terminates on existing cyclic data)', async () => {
    const { repo, manager } = makeRepo({ a: 'b', b: 'a' });
    const ids = await repo.findDescendantIds('a');
    expect(ids.sort()).toEqual(['a', 'b']);
    const sql = manager.query.mock.calls[0][0] as string;
    expect(sql).toMatch(/depth < 1000/);
    expect(sql).toMatch(/SELECT DISTINCT id/);
  });

  it('F1: a cycle is rejected at ANY depth (chain of 60 levels, move the root under the deepest)', async () => {
    const tree: Record<string, string | null> = { c0: null };
    for (let i = 1; i < 60; i += 1) tree[`c${i}`] = `c${i - 1}`;
    const { service, rows } = setup(tree);
    for (const deep of ['c10', 'c32', 'c33', 'c34', 'c59']) {
      await expect(service.update('u', 'c0', { parentId: deep })).rejects.toBeInstanceOf(
        CategoryParentCycleException,
      );
    }
    expect(rows.get('c0')!.parentId).toBeNull();
    // a legal deep move still works: leaf under the root
    await service.update('u', 'c59', { parentId: 'c0' });
    expect(rows.get('c59')!.parentId).toBe('c0');
  });

  it('F-R2-5: a parent nested 1000+ levels deep is refused with the documented message; 999 still works', async () => {
    const mk = (n: number) => {
      const t: Record<string, string | null> = { c0: null, lone: null };
      for (let i = 1; i < n; i += 1) t[`c${i}`] = `c${i - 1}`;
      return t;
    };
    const deep = setup(mk(1001)); // c1000 has 1001 nodes on its way to the root
    const err = (await deep.service
      .update('u', 'lone', { parentId: 'c1000' })
      .catch((e: unknown) => e)) as CategoryParentCycleException;
    expect(err).toBeInstanceOf(CategoryParentCycleException);
    expect(JSON.stringify(err.getResponse())).toContain('1000 levels or deeper');
    const ok = setup(mk(999));
    await ok.service.update('u', 'lone', { parentId: 'c998' });
    expect(ok.rows.get('lone')!.parentId).toBe('c998');
  });

  it('F1: a walk that never reaches a root (existing loop elsewhere) is refused, not hung', async () => {
    const { service } = setup({ a: 'b', b: 'a', x: null });
    await expect(service.update('u', 'x', { parentId: 'a' })).rejects.toBeInstanceOf(
      CategoryParentCycleException,
    );
  });
});

/**
 * Real-Postgres check of the ancestor walk (gated: set TEST_DB_URL to a
 * throwaway database; the categories table is created and dropped).
 */
const DB_URL = process.env.TEST_DB_URL;
(DB_URL ? describe : describe.skip)('category cycle guard on real Postgres (P5)', () => {
  jest.setTimeout(60000);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Category } = require('../entities/category.entity') as typeof import('../entities/category.entity');
  let ds: import('typeorm').DataSource;
  beforeAll(async () => {
    ds = await openScratchDb('t_categories', { entities: [Category], synchronize: true });
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_categories');
  });

  it('chain of 60: every deep re-parent of the root is rejected, a legal one passes; concurrent opposite moves never both win', async () => {
    await ds.query('DELETE FROM categories');
    const repo = new CategoriesRepository(ds.getRepository(Category));
    const service = new CategoriesService(repo, { info: jest.fn() } as never);
    for (let i = 0; i < 60; i += 1) {
      await ds.query(
        `INSERT INTO categories(id, slug, name, name_vi, parent_id) VALUES ($1, $1, $1, $1, $2)`,
        [`c${i}`, i === 0 ? null : `c${i - 1}`],
      );
    }
    for (const deep of ['c10', 'c32', 'c33', 'c34', 'c59'])
      await expect(service.update('u', 'c0', { parentId: deep })).rejects.toBeInstanceOf(CategoryParentCycleException);
    await service.update('u', 'c59', { parentId: 'c0' });

    await ds.query(`INSERT INTO categories(id, slug, name, name_vi) VALUES ('a','a','a','a'), ('b','b','b','b')`);
    const res = await Promise.allSettled([
      service.update('u', 'a', { parentId: 'b' }),
      service.update('u', 'b', { parentId: 'a' }),
    ]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });
});
