export type ListingParams = Record<string, string | string[] | undefined>;

export function parseListing(params: ListingParams) {
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 100) : '';
  const categorySlug = typeof params.category === 'string' && params.category.length <= 96 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(params.category) ? params.category : '';
  const value = typeof params.page === 'string' && /^\d{1,4}$/.test(params.page) ? Number(params.page) : 1;
  return { query, categorySlug, page: Math.min(1000, Math.max(1, value)) };
}

export function hasIndexableListingParams(params: ListingParams, page: number) {
  return Object.keys(params).length === 0 || (Object.keys(params).length === 1 && page > 1 && params.page === String(page));
}

export function listingCanonical(path: string, page: number) {
  return page > 1 ? path + '?page=' + page : path;
}
