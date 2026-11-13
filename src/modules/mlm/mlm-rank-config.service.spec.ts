import { MlmRankConfigService } from './mlm-rank-config.service';

function build(existing: Array<Record<string, unknown>>) {
  const inserted: Array<Record<string, unknown>> = [];
  const qb: any = {
    insert: () => qb,
    values: (v: Array<Record<string, unknown>>) => {
      inserted.push(...v);
      return qb;
    },
    orIgnore: jest.fn(() => qb),
    execute: jest.fn(async () => undefined),
  };
  const ranks: any = {
    find: jest.fn(async () => existing),
    update: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: () => qb,
  };
  const svc = new MlmRankConfigService(ranks, {} as never, {} as never, {} as never, {} as never);
  return { svc, ranks, inserted, qb };
}

describe('MlmRankConfigService.ensureSeeded (M5)', () => {
  it('empty table: seeds all default ranks 0..10', async () => {
    const h = build([]);
    await h.svc.ensureSeeded();
    expect(h.inserted.map((r) => r.rank)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(h.qb.orIgnore).toHaveBeenCalled();
  });

  it('all ranks present (admin edited): never updates or inserts anything', async () => {
    const h = build(Array.from({ length: 11 }, (_, i) => ({ rank: i })));
    await h.svc.ensureSeeded();
    expect(h.ranks.update).not.toHaveBeenCalled();
    expect(h.ranks.save).not.toHaveBeenCalled();
    expect(h.inserted).toHaveLength(0);
  });

  it('only the missing rank is inserted; existing rows are left untouched', async () => {
    const h = build([0, 1, 2, 3, 4, 5, 6, 7, 8, 10].map((rank) => ({ rank })));
    await h.svc.ensureSeeded();
    expect(h.inserted.map((r) => r.rank)).toEqual([9]);
    expect(h.ranks.update).not.toHaveBeenCalled();
  });
});
