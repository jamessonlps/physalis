import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { keysAffectedByViewWrite, viewKeys } from '../../api/query-keys/view';
import { viewDrafts } from '../../api/browser-state/view-drafts';
import { fetchViews } from '../../api/endpoints/views';
import { openEntryOf, toCreateResult, toWriteResult, type ViewActionResult } from '../../api/mappers/views';
import {
  buildViewEntries,
  NO_SUCH_VIEW,
  planCreate,
  planDelete,
  planDuplicate,
  planRename,
  planSave,
  planSaveAsNew,
  resolveViewState,
  runViewAction,
  type ViewAction,
} from '../../api/workflows/views';
import type { DataHooks } from '../hook-types';
import { DEFAULT_VIEW } from '../list-defaults';
import { api } from '../source';
import { useListFields } from './fields';
import { requireWorkspace, useActiveWorkspaceId } from './shared';

export const viewHooks: Pick<DataHooks, 'useListViews'> = {
  useListViews: (listId, viewId, kind) => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const fields = useListFields(listId);
    const rows = useQuery({
      queryKey: viewKeys.list(workspaceId ?? '', listId),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchViews(api, workspaceId, listId, signal),
    });
    const entries = useMemo(() => buildViewEntries(rows.data ?? null, fields, DEFAULT_VIEW), [rows.data, fields]);
    const entry = openEntryOf(entries, rows.data !== undefined, viewId, kind);
    const draft = useSyncExternalStore(
      viewDrafts.subscribe,
      () => viewDrafts.get(listId, entry.view.id),
      () => undefined,
    );
    const state = useMemo(() => resolveViewState({ entries, entry, draft, fields }), [entries, entry, draft, fields]);
    const reload = useCallback(async () => {
      if (workspaceId === null) return;
      await Promise.all(keysAffectedByViewWrite(workspaceId, listId).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }, [queryClient, workspaceId, listId]);

    const run = useCallback(
      async (action: ViewAction | null): Promise<ViewActionResult> => {
        if (action === null) return NO_SUCH_VIEW;
        return runViewAction({ client: api, workspaceId: requireWorkspace(workspaceId), listId, drafts: viewDrafts, reload }, action);
      },
      [workspaceId, listId, reload],
    );
    const entryOf = useCallback((id: string) => entries.all.find((entry) => entry.view.id === id), [entries]);

    return {
      views: state.views,
      active: state.entry.view,
      options: state.options,
      dirty: state.dirty,
      change: (patch) => {
        viewDrafts.change(listId, state.entry.view.id, state.entry.view.options, patch);
      },
      save: async () => toWriteResult(await run(planSave(state.entry, state.options))),
      discard: () => {
        viewDrafts.discard(listId, state.entry.view.id);
      },
      saveAsNew: async (name) => toCreateResult(await run(planSaveAsNew(state.entry, name, state.options))),
      create: async (newKind, name) => toCreateResult(await run(planCreate(newKind, name, fields, DEFAULT_VIEW))),
      rename: async (id, name) => {
        const entry = entryOf(id);
        return toWriteResult(await run(entry === undefined ? null : planRename(entry, name)));
      },
      duplicate: async (id) => {
        const entry = entryOf(id);
        const options = entry === undefined ? undefined : id === state.entry.view.id ? state.options : (viewDrafts.get(listId, id) ?? entry.view.options);
        return toCreateResult(await run(entry === undefined || options === undefined ? null : planDuplicate(entry, entries, options)));
      },
      remove: async (id) => {
        const entry = entryOf(id);
        return toWriteResult(await run(entry === undefined ? null : planDelete(entry)));
      },
    };
  },
};
