export const MAX_LIST_PAGE_SIZE: number;
export const MAX_LIST_PAGE_NUMBER: number;

export interface ParsedPaginationParams {
  page: number;
  limit: number;
  maxLimit: number;
  offset: number;
  q: string;
}

export interface PaginationMetadata {
  page: number;
  limit: number;
  maxLimit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export function parsePaginationParams(
  searchParams: URLSearchParams | Record<string, string | null | undefined> | null | undefined,
  options?: { defaultLimit?: number; maxLimit?: number },
): ParsedPaginationParams;

export function paginateItems<T>(
  items: T[],
  params?: Partial<ParsedPaginationParams>,
): {
  items: T[];
  pagination: PaginationMetadata;
};
