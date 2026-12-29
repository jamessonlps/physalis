import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import { toApiStatusGroup } from '../../api/endpoints/hierarchy';
import {
  createListStatus,
  deleteListStatus,
  fetchListStatuses,
  reorderListStatus,
  replaceListStatuses,
  toApiStatusChanges,
  updateListStatus,
} from '../../api/endpoints/statuses';
import { toListStatusItems, toStatusListOptions, toStatusTemplates } from '../../api/mappers/statuses';
import { statusErrorMessage } from '../../api/presenters/statuses';
import { keysAffectedByStatusWrite, statusKeys } from '../../api/query-keys/statuses';
import type { DataHooks } from '../hook-types';
import { api } from '../source';
import { requireWorkspace, useActiveWorkspaceId, useHierarchyIndex, useInvalidate } from './shared';

const TEMPLATES = toStatusTemplates();

export const statusHooks: Pick<DataHooks, 'useStatusEditor'> = {
  useStatusEditor: (listId) => {
    const workspaceId = useActiveWorkspaceId();
    const { index } = useHierarchyIndex();
    const usage = useQuery({
      queryKey: statusKeys.list(workspaceId ?? '', listId),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchListStatuses(api, workspaceId, listId, signal),
    });
    const invalidate = useInvalidate(keysAffectedByStatusWrite);
    const { mutateAsync, isPending } = useMutation({ mutationFn: (write: () => Promise<unknown>) => write(), onSettled: invalidate });
    const [failure, setFailure] = useState<{ listId: string; message: string } | null>(null);
    const run = useCallback(
      (write: () => Promise<unknown>) => {
        setFailure(null);
        mutateAsync(write).catch((error: unknown) => {
          setFailure({ listId, message: statusErrorMessage(error) });
        });
      },
      [mutateAsync, listId],
    );
    const items = useMemo(() => (usage.data ? toListStatusItems(usage.data) : null), [usage.data]);
    const lists = useMemo(() => (index ? toStatusListOptions(index, listId) : null), [index, listId]);
    const error = failure?.listId === listId ? failure.message : null;
    return useMemo(() => {
      if (items === null || lists === null) return null;
      const ws = () => requireWorkspace(workspaceId);
      return {
        statuses: items,
        templates: TEMPLATES,
        lists,
        busy: isPending,
        error,
        onCreate: (input) => {
          run(() => createListStatus(api, ws(), listId, { name: input.name, color: input.color, group: toApiStatusGroup(input.group) }));
        },
        onUpdate: (id, changes) => {
          run(() => updateListStatus(api, ws(), listId, id, toApiStatusChanges(changes)));
        },
        onReorder: (id, place) => {
          run(() => reorderListStatus(api, ws(), listId, id, place));
        },
        onDelete: (id, targetStatusId) => {
          run(() => deleteListStatus(api, ws(), listId, id, targetStatusId));
        },
        onReplace: (source) => {
          run(() => replaceListStatuses(api, ws(), listId, source));
        },
      };
    }, [items, lists, isPending, error, run, workspaceId, listId]);
  },
};
