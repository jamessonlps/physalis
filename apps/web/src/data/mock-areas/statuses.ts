import type { StatusEditorOptions, StatusListOption } from '@physalis/ui';
import { useCallback, useMemo, useState } from 'react';

import { listOf, pathOf } from './selectors/base';
import { applyStatusWrite, createStatus, deleteStatus, reorderStatus, replaceStatuses, statusUsage, updateStatus } from './status-sim';
import { pathText } from '../../api/presenters/paths';
import { toStatusTemplates } from '../../api/mappers/statuses';
import type { AppState } from './engine/types';
import type { DataHooks } from '../hook-types';
import { useAppState } from './shared';

const STATUS_TEMPLATES = toStatusTemplates();

function statusListOptions(state: AppState, listId: string): StatusListOption[] {
  return state.lists
    .filter((list) => list.id !== listId)
    .map((list) => ({
      id: list.id,
      name: list.name,
      path: pathText(pathOf(state, list.id)),
      statuses: list.statuses.map((status) => ({ name: status.name, color: status.color ?? 'gray', group: status.group })),
    }));
}

function useStatusEditor(listId: string): StatusEditorOptions | null {
  const state = useAppState();
  const [failure, setFailure] = useState<{ listId: string; message: string } | null>(null);
  const exists = listOf(state, listId) !== undefined;
  const statuses = useMemo(() => statusUsage(state, listId), [state, listId]);
  const lists = useMemo(() => statusListOptions(state, listId), [state, listId]);
  const run = useCallback(
    (operation: Parameters<typeof applyStatusWrite>[0]) => {
      const message = applyStatusWrite(operation);
      setFailure(message === null ? null : { listId, message });
    },
    [listId],
  );
  const error = failure?.listId === listId ? failure.message : null;
  return useMemo(
    () =>
      exists
        ? {
            statuses,
            templates: STATUS_TEMPLATES,
            lists,
            busy: false,
            error,
            onCreate: (input) => {
              run((current) => createStatus(current, listId, input));
            },
            onUpdate: (id, changes) => {
              run((current) => updateStatus(current, listId, id, changes));
            },
            onReorder: (id, place) => {
              run((current) => reorderStatus(current, listId, id, place));
            },
            onDelete: (id, targetStatusId) => {
              run((current) => deleteStatus(current, listId, id, targetStatusId));
            },
            onReplace: (source) => {
              run((current) => replaceStatuses(current, listId, source));
            },
          }
        : null,
    [exists, statuses, lists, error, run, listId],
  );
}

export const statusHooks: Pick<DataHooks, 'useStatusEditor'> = { useStatusEditor };
