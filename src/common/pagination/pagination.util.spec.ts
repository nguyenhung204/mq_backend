import {
  buildPaginationMeta,
  getSkipTake,
  normalizePagination,
  toPaginatedData,
} from './pagination.util';

describe('pagination utils', () => {
  it('normalizes page and pageSize with defaults and caps', () => {
    expect(normalizePagination()).toEqual({ page: 1, pageSize: 20 });
    expect(normalizePagination(0, 0)).toEqual({ page: 1, pageSize: 1 });
    expect(normalizePagination(2, 500)).toEqual({ page: 2, pageSize: 100 });
  });

  it('computes skip/take', () => {
    expect(getSkipTake({ page: 3, pageSize: 20 })).toEqual({
      skip: 40,
      take: 20,
    });
  });

  it('builds meta including totalPages', () => {
    expect(buildPaginationMeta({ page: 1, pageSize: 20 }, 45)).toEqual({
      page: 1,
      pageSize: 20,
      total: 45,
      totalPages: 3,
    });
    expect(buildPaginationMeta({ page: 1, pageSize: 20 }, 0).totalPages).toBe(
      0,
    );
  });

  it('wraps items into paginated data', () => {
    expect(toPaginatedData(['a', 'b'], 2, { page: 1, pageSize: 20 })).toEqual({
      items: ['a', 'b'],
      meta: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
    });
  });
});
