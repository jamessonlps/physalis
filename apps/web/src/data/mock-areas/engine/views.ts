import {
  copyName,
  defaultColumnsFor,
  resolveColumns,
  sameOptions,
  type ListViewOptions,
  type SavedView,
  type ViewKind,
} from '@physalis/ui';

import { BOARD_VIEW_ID, DEFAULT_VIEW, LIST_VIEW_ID } from '../../list-defaults';
import { getState, mutate } from './store';
import { listFields } from '../selectors/base';
import type { AppState } from './types';

export { BOARD_VIEW_ID, LIST_VIEW_ID };

export function defaultOptions(state: AppState, listId: string): ListViewOptions {
  return { ...DEFAULT_VIEW, columns: defaultColumnsFor(listFields(state, listId)) };
}

function originViews(state: AppState, listId: string): SavedView[] {
  const options = defaultOptions(state, listId);
  return [
    { id: BOARD_VIEW_ID, name: 'Board', kind: 'board', builtIn: true, options },
    { id: LIST_VIEW_ID, name: 'List', kind: 'list', builtIn: true, options },
  ];
}

export function savedViewsOf(state: AppState, listId: string): SavedView[] {
  return state.savedViews[listId] ?? originViews(state, listId);
}

export function activeViewOf(state: AppState, listId: string, viewId: string | undefined, kind: ViewKind): SavedView {
  const views = savedViewsOf(state, listId);
  const fallback = views.find((view) => view.id === (kind === 'list' ? LIST_VIEW_ID : BOARD_VIEW_ID)) ?? views[0];
  const asked = views.find((view) => view.id === viewId);
  return asked ?? fallback ?? originViews(state, listId)[0] ?? { id: LIST_VIEW_ID, name: 'List', kind, builtIn: true, options: DEFAULT_VIEW };
}

function draftKey(listId: string, viewId: string): string {
  return `${listId}:${viewId}`;
}

export function effectiveOptions(state: AppState, listId: string, view: SavedView): ListViewOptions {
  const options = state.viewDrafts[draftKey(listId, view.id)] ?? view.options;
  return { ...options, columns: resolveColumns(options.columns, listFields(state, listId)) };
}

export function isDirty(state: AppState, listId: string, view: SavedView): boolean {
  const draft = state.viewDrafts[draftKey(listId, view.id)];
  return draft !== undefined && !sameOptions(draft, view.options);
}

function withViews(current: AppState, listId: string, views: SavedView[]): AppState {
  return { ...current, savedViews: { ...current.savedViews, [listId]: views } };
}

function withoutDraft(current: AppState, listId: string, viewId: string): AppState {
  const key = draftKey(listId, viewId);
  return { ...current, viewDrafts: Object.fromEntries(Object.entries(current.viewDrafts).filter(([name]) => name !== key)) };
}

export function changeView(listId: string, view: SavedView, patch: Partial<ListViewOptions>) {
  mutate((current) => {
    const base = current.viewDrafts[draftKey(listId, view.id)] ?? view.options;
    return { ...current, viewDrafts: { ...current.viewDrafts, [draftKey(listId, view.id)]: { ...base, ...patch } } };
  });
}

export function saveView(listId: string, viewId: string) {
  mutate((current) => {
    const draft = current.viewDrafts[draftKey(listId, viewId)];
    if (!draft) return current;
    const views = savedViewsOf(current, listId).map((view) => (view.id === viewId ? { ...view, options: draft } : view));
    return withoutDraft(withViews(current, listId, views), listId, viewId);
  });
}

export function discardView(listId: string, viewId: string) {
  mutate((current) => withoutDraft(current, listId, viewId));
}

function newViewId(current: AppState): [string, AppState] {
  return [`view-n${String(current.nextId)}`, { ...current, nextId: current.nextId + 1 }];
}

export function createView(listId: string, kind: ViewKind, name: string, options?: ListViewOptions): string {
  let id = '';
  mutate((current) => {
    const [viewId, next] = newViewId(current);
    id = viewId;
    const views = savedViewsOf(next, listId);
    return withViews(next, listId, [...views, { id: viewId, name, kind, builtIn: false, options: options ?? defaultOptions(next, listId) }]);
  });
  return id;
}

export function saveAsNewView(listId: string, viewId: string, name: string): string | null {
  const state = getState();
  const source = savedViewsOf(state, listId).find((view) => view.id === viewId);
  if (!source) return null;
  const options = effectiveOptions(state, listId, source);
  const id = createView(listId, source.kind, name, options);
  discardView(listId, viewId);
  return id;
}

export function renameView(listId: string, viewId: string, name: string) {
  mutate((current) =>
    withViews(
      current,
      listId,
      savedViewsOf(current, listId).map((view) => (view.id === viewId && !view.builtIn ? { ...view, name } : view)),
    ),
  );
}

export function duplicateView(listId: string, viewId: string): string | null {
  const state = getState();
  const source = savedViewsOf(state, listId).find((view) => view.id === viewId);
  if (!source) return null;
  const names = savedViewsOf(state, listId).map((view) => view.name);
  return createView(listId, source.kind, copyName(source.name, names), effectiveOptions(state, listId, source));
}

export function deleteView(listId: string, viewId: string) {
  mutate((current) =>
    withoutDraft(
      withViews(
        current,
        listId,
        savedViewsOf(current, listId).filter((view) => view.id !== viewId || view.builtIn),
      ),
      listId,
      viewId,
    ),
  );
}

export function pruneViews(current: AppState, prune: (options: ListViewOptions) => ListViewOptions): AppState {
  const savedViews: AppState['savedViews'] = {};
  for (const [listId, views] of Object.entries(current.savedViews)) {
    savedViews[listId] = views.map((view) => ({ ...view, options: prune(view.options) }));
  }
  const viewDrafts: AppState['viewDrafts'] = {};
  for (const [key, options] of Object.entries(current.viewDrafts)) viewDrafts[key] = prune(options);
  return { ...current, savedViews, viewDrafts };
}
