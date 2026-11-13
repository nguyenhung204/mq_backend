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
    if (sql.includes('RECURSIVE')) {
      // depth-capped walk like the CTE (cycle-safe)
      const out = new Set<string>();
      let frontier = [params![0]];
      for (let depth = 0; depth < 32 && frontier.length; depth += 1) {
        const next: string[] = [];
        for (const id of frontier) {
          if (rows.has(id)) out.add(id);
          for (const r of rows.values()) if (r.parentId === id) next.push(r.id);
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
    expect(sql).toMatch(/depth < 32/);
    expect(sql).toMatch(/SELECT DISTINCT id/);
  });
});
