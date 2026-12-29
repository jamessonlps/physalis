import { isApiError } from '../core/errors';
import type { SearchFilterParams } from '../endpoints/search';

export function isSearchPeriodInverted(params: SearchFilterParams): boolean {
  return params.updatedFrom !== null && params.updatedTo !== null && params.updatedFrom > params.updatedTo;
}

export const PALETTE_QUERY_OPTIONS = { retry: false, meta: { routeOnError: 'unauthenticated-only' } } as const;

export function isStaleSearchCursor(error: unknown): boolean {
  return isApiError(error) && error.kind === 'validation' && error.issues.some((issue) => issue.code === 'cursor_stale' && issue.path.length === 1 && issue.path[0] === 'cursor');
}
