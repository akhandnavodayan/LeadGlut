"use strict";

const MAX_LIST_PAGE_SIZE = 100;
const MAX_LIST_PAGE_NUMBER = 10_000;

function parsePositiveInt(rawValue, fallback) {
  if (rawValue === null || rawValue === undefined || rawValue === "") return fallback;
  const parsed = Number.parseInt(String(rawValue), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
}

/**
 * Parses standard `?page=&limit=&q=` query parameters with a strict server-side page-size cap.
 */
function parsePaginationParams(searchParams, options = {}) {
  const maxLimit = Math.max(
    1,
    Math.min(MAX_LIST_PAGE_SIZE, Number(options.maxLimit ?? MAX_LIST_PAGE_SIZE)),
  );
  const defaultLimit = Math.max(
    1,
    Math.min(maxLimit, Number(options.defaultLimit ?? 50)),
  );

  const getter =
    searchParams && typeof searchParams.get === "function"
      ? (key) => searchParams.get(key)
      : (key) => (searchParams && typeof searchParams === "object" ? searchParams[key] ?? null : null);

  const rawPage = parsePositiveInt(getter("page"), 1);
  const rawLimit = parsePositiveInt(getter("limit"), defaultLimit);
  const page = Math.min(MAX_LIST_PAGE_NUMBER, rawPage);
  const limit = Math.max(1, Math.min(maxLimit, rawLimit));
  const rawQuery = getter("q");
  const q = typeof rawQuery === "string" ? rawQuery.trim().slice(0, 120) : "";

  return {
    page,
    limit,
    maxLimit,
    offset: (page - 1) * limit,
    q,
  };
}

/**
 * Slices a list array according to parsed pagination params and returns consistent page metadata.
 */
function paginateItems(items, params = {}) {
  const list = Array.isArray(items) ? items : [];
  const maxLimit = Math.max(
    1,
    Math.min(MAX_LIST_PAGE_SIZE, Number(params.maxLimit ?? MAX_LIST_PAGE_SIZE)),
  );
  const limit = Math.max(1, Math.min(maxLimit, Number(params.limit ?? 50)));
  const page = Math.max(1, Math.min(MAX_LIST_PAGE_NUMBER, Number(params.page ?? 1)));
  const offset = (page - 1) * limit;
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const pageItems = list.slice(offset, offset + limit);

  return {
    items: pageItems,
    pagination: {
      page,
      limit,
      maxLimit,
      total,
      totalPages,
      hasMore: offset + pageItems.length < total,
    },
  };
}

module.exports = {
  MAX_LIST_PAGE_NUMBER,
  MAX_LIST_PAGE_SIZE,
  paginateItems,
  parsePaginationParams,
};
