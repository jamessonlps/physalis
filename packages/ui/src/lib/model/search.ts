import type { StatusGroup } from '#lib/model/base';
import type { LocatedTask } from '#lib/model/list-views';

export interface HighlightedPart {
  text: string;
  match: boolean;
}

export type SearchLayer = 'lexical' | 'semantic';

export interface SearchResult extends LocatedTask {
  kind: 'task';
  snippet: HighlightedPart[] | null;
  matched: SearchLayer[];
}

export interface DocSearchResult {
  kind: 'doc';
  id: string;
  title: string;
  location: string;
  snippet: HighlightedPart[] | null;
  matched: SearchLayer[];
}

export type SearchItem = SearchResult | DocSearchResult;

export interface CommandPaletteDoc {
  ref: string;
  title: string;
  location: string;
}

export type SearchKindFilter = 'all' | 'task' | 'doc';

export interface SearchFilters {
  kind: SearchKindFilter;
  listIds: string[];
  statusGroups: StatusGroup[];
  period: SearchPeriod;
}

export type SearchPeriod =
  | { kind: 'any' }
  | { kind: 'today' }
  | { kind: 'last-7-days' }
  | { kind: 'last-30-days' }
  | { kind: 'custom'; from: string | null; to: string | null };

export const NO_SEARCH_FILTERS: SearchFilters = { kind: 'all', listIds: [], statusGroups: [], period: { kind: 'any' } };
