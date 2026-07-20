import { PAGINATION } from './pagination.constants';
import {
  PaginatedData,
  PaginationInput,
  PaginationMeta,
} from './pagination.types';

export function normalizePagination(
  page?: number,
  pageSize?: number,
): PaginationInput {
  const safePage = Number.isFinite(page)
    ? Math.max(PAGINATION.DEFAULT_PAGE, Math.floor(page as number))
    : PAGINATION.DEFAULT_PAGE;

  const rawSize = Number.isFinite(pageSize)
    ? Math.floor(pageSize as number)
    : PAGINATION.DEFAULT_PAGE_SIZE;

  const safePageSize = Math.min(
    PAGINATION.MAX_PAGE_SIZE,
    Math.max(1, rawSize),
  );

  return {
    page: safePage,
    pageSize: safePageSize,
  };
}

export function getSkipTake(input: PaginationInput): {
  skip: number;
  take: number;
} {
  return {
    skip: (input.page - 1) * input.pageSize,
    take: input.pageSize,
  };
}

export function buildPaginationMeta(
  input: PaginationInput,
  total: number,
): PaginationMeta {
  const safeTotal = Math.max(0, total);
  return {
    page: input.page,
    pageSize: input.pageSize,
    total: safeTotal,
    totalPages: safeTotal === 0 ? 0 : Math.ceil(safeTotal / input.pageSize),
  };
}

export function toPaginatedData<T>(
  items: T[],
  total: number,
  input: PaginationInput,
): PaginatedData<T> {
  return {
    items,
    meta: buildPaginationMeta(input, total),
  };
}
