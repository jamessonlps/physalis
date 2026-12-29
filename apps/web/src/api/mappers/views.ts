import { View, type CreateViewInput, type ViewOptions } from '@physalis/contracts';
import type { ListViewOptions, SavedView, ViewKind } from '@physalis/ui';

import type { WriteFailure } from '../core/errors';

export type ViewOptionsInput = CreateViewInput['options'];

export function toListViewOptions(options: ViewOptions): ListViewOptions {
  return {
    sort: options.sort,
    groupBy: options.groupBy,
    columns: [...options.columns],
    priorities: [...options.priorities],
    types: [...options.types],
    showClosed: options.showClosed,
    tagIds: [...options.tagIds],
    cardFieldIds: [...options.cardFieldIds],
    query: options.query,
    filter: options.filter,
  };
}

export function toViewOptions(options: ListViewOptions): ViewOptionsInput {
  return {
    version: 1,
    sort: options.sort,
    groupBy: options.groupBy,
    columns: [...options.columns],
    priorities: [...options.priorities],
    types: [...options.types],
    showClosed: options.showClosed,
    tagIds: [...options.tagIds],
    cardFieldIds: [...options.cardFieldIds],
    query: options.query,
    filter: options.filter,
  };
}

export function toSavedView(view: View): SavedView {
  return { id: view.id, name: view.name, kind: view.kind, builtIn: view.builtIn, options: toListViewOptions(view.options) };
}

export interface ViewEntry {
  view: SavedView;
  remote: { id: string; revision: number } | null;
}

export interface ViewEntries {
  origins: Record<ViewKind, ViewEntry>;
  all: ViewEntry[];
}

export function openEntryOf(entries: ViewEntries, loaded: boolean, viewId: string | undefined, kind: ViewKind): ViewEntry {
  const asked = loaded ? entries.all.find((item) => item.view.id === viewId) : undefined;
  return asked ?? entries.origins[kind];
}

export type ViewActionResult = { ok: true; created: SavedView | null } | { ok: false; reason: 'conflict' } | ({ ok: false } & WriteFailure);

export type ViewWriteResult = { ok: true } | { ok: false; reason: 'conflict' } | ({ ok: false } & WriteFailure);

export type ViewCreateResult = { ok: true; view: SavedView } | ({ ok: false } & WriteFailure);

export function toWriteResult(result: ViewActionResult): ViewWriteResult {
  return result.ok ? { ok: true } : result;
}

export function toCreateResult(result: ViewActionResult): ViewCreateResult {
  if (result.ok) return result.created === null ? { ok: false, reason: 'failed', traceId: null } : { ok: true, view: result.created };
  return result.reason === 'conflict' ? { ok: false, reason: 'failed', traceId: null } : result;
}
