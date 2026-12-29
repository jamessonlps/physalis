import type { ViewKind, SavedView } from '@physalis/ui';

import * as store from './engine/store';
import type { ViewCreateResult, ViewWriteResult } from '../../api/mappers/views';
import * as views from './engine/views';
import type { ListViews, DataHooks } from '../hook-types';
import { useAppState, settle } from './shared';

type ViewWrites = Pick<ListViews, 'change' | 'save' | 'discard' | 'saveAsNew' | 'create' | 'rename' | 'duplicate' | 'remove'>;

export function buildListViewActions(listId: string, active: SavedView): ViewWrites {
  const activeId = active.id;
  const find = (id: string | null): SavedView | null =>
    id === null ? null : (views.savedViewsOf(store.getState(), listId).find((view) => view.id === id) ?? null);
  const created = (id: string | null): ViewCreateResult => {
    const view = find(id);
    return view === null ? { ok: false, reason: 'not-found' } : { ok: true, view };
  };
  return {
    change: (patch) => {
      views.changeView(listId, active, patch);
    },
    save: () =>
      settle((): ViewWriteResult => {
        views.saveView(listId, activeId);
        return { ok: true };
      }),
    discard: () => {
      views.discardView(listId, activeId);
    },
    saveAsNew: (name) => settle(() => created(views.saveAsNewView(listId, activeId, name))),
    create: (kind, name) => settle(() => created(views.createView(listId, kind, name))),
    rename: (id, name) =>
      settle((): ViewWriteResult => {
        views.renameView(listId, id, name);
        return { ok: true };
      }),
    duplicate: (id) => settle(() => created(views.duplicateView(listId, id))),
    remove: (id) =>
      settle((): ViewWriteResult => {
        views.deleteView(listId, id);
        return { ok: true };
      }),
  };
}

function useListViews(listId: string, viewId: string | undefined, kind: ViewKind): ListViews {
  const state = useAppState();
  const all = views.savedViewsOf(state, listId);
  const active = views.activeViewOf(state, listId, viewId, kind);
  const options = views.effectiveOptions(state, listId, active);
  const dirty = views.isDirty(state, listId, active);
  return { views: all, active, options, dirty, ...buildListViewActions(listId, active) };
}

export const viewHooks: Pick<DataHooks, 'useListViews'> = { useListViews };
