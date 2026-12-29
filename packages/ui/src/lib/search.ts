import { m } from '@physalis/i18n';

import type { SearchFilters, SearchItem, SearchKindFilter, SearchLayer } from '#lib/domain';

export const SEARCH_DEGRADED_TITLE = m.search.degradedTitle;
export const SEARCH_DEGRADED_BODY = m.search.degradedBody;
export const SEARCH_DEGRADED_EMPTY = m.search.degradedEmpty;
export const PALETTE_DEGRADED = m.search.paletteDegraded;

export const SEARCH_LAYER_LABEL = m.search.layerLabel;
export const SEARCH_LAYER_HINT = m.search.layerHint;

export const SEARCH_KIND_PREFIX = m.search.kindPrefix;
export const SEARCH_KIND_ARIA = m.search.kindAria;
export const SEARCH_KIND_FILTERS: readonly SearchKindFilter[] = ['all', 'task', 'doc'];
export const SEARCH_KIND_LABEL: Record<SearchKindFilter, string> = {
  all: m.search.kindAll,
  task: m.search.kindTask,
  doc: m.search.kindDoc,
};

export const DOCS_WITHOUT_STATUS_NOTE = m.search.docsWithoutStatusNote;
export const DOCS_WITHOUT_STATUS_EMPTY = m.search.docsWithoutStatusEmpty;

export function isSemanticOnly(matched: SearchLayer[]): boolean {
  return matched.length === 1 && matched[0] === 'semantic';
}

export function statusFilterDropsDocs(filters: Pick<SearchFilters, 'kind' | 'statusGroups'>): boolean {
  return filters.kind !== 'task' && filters.statusGroups.length > 0;
}

export function docsOnlyWithStatus(filters: Pick<SearchFilters, 'kind' | 'statusGroups'>): boolean {
  return filters.kind === 'doc' && filters.statusGroups.length > 0;
}

export function searchItemKey(item: SearchItem): string {
  return item.kind === 'task' ? `task:${item.task.id}` : `doc:${item.id}`;
}

export interface PaletteHighlight {
  value: string;
  moved: boolean;
}

export const PALETTE_HIGHLIGHT_START: PaletteHighlight = { value: '', moved: false };

export function paletteHighlightValue(highlight: PaletteHighlight, items: readonly string[]): string {
  if (highlight.moved && items.includes(highlight.value)) return highlight.value;
  return items[0] ?? '';
}

export function paletteHighlightMove(highlight: PaletteHighlight, items: readonly string[], next: string): PaletteHighlight {
  const current = paletteHighlightValue(highlight, items);
  if (next !== current && items.includes(next)) return { value: next, moved: true };
  return highlight.value === current ? highlight : { value: current, moved: highlight.moved };
}
