import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { generateDescription, generateFilter, generateSubtasks } from '../../api/workflows/ai-actions';
import { queryKeys } from '../../api/query-keys/index';
import type { DataHooks } from '../hook-types';
import { api } from '../source';
import {
  discardListFilter,
  discardTaskAi,
  filterAiOf,
  generateListFilter,
  generateTaskDescription,
  generateTaskSubtasks,
  getAiActionsState,
  subscribeAiActions,
  taskAiOf,
  watchAiSession,
} from './ai-actions-store';
import { readClock, useActiveWorkspaceId } from './shared';

function useAiActionsState() {
  watchAiSession(useQueryClient());
  return useSyncExternalStore(subscribeAiActions, getAiActionsState, getAiActionsState);
}

function useRefreshSpend(workspaceId: string | null) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    if (workspaceId === null) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.aiProviders(workspaceId) });
  }, [queryClient, workspaceId]);
}

export const aiActionHooks: Pick<DataHooks, 'useTaskAi' | 'useFilterAi'> = {
  useTaskAi: (taskId) => {
    const workspaceId = useActiveWorkspaceId();
    const store = useAiActionsState();
    const refreshSpend = useRefreshSpend(workspaceId);
    return useMemo(() => {
      if (workspaceId === null || taskId === undefined) return undefined;
      const current = taskAiOf(store, workspaceId, taskId);
      return {
        description: current.description,
        subtasks: current.subtasks,
        onGenerate: (kind) => {
          if (kind === 'description') generateTaskDescription(workspaceId, taskId, (signal) => generateDescription(api, workspaceId, taskId, signal), refreshSpend);
          else generateTaskSubtasks(workspaceId, taskId, (signal) => generateSubtasks(api, workspaceId, taskId, signal), refreshSpend);
        },
        onDiscard: (kind) => {
          discardTaskAi(workspaceId, taskId, kind);
        },
      };
    }, [store, workspaceId, taskId, refreshSpend]);
  },
  useFilterAi: (listId) => {
    const workspaceId = useActiveWorkspaceId();
    const store = useAiActionsState();
    const refreshSpend = useRefreshSpend(workspaceId);
    return useMemo(() => {
      const current = workspaceId === null ? filterAiOf(store, '', listId) : filterAiOf(store, workspaceId, listId);
      return {
        run: current.run,
        phrase: current.phrase,
        onGenerate: (phrase) => {
          if (workspaceId === null) return;
          const { today } = readClock();
          generateListFilter(workspaceId, listId, phrase, (signal) => generateFilter(api, workspaceId, listId, phrase, today, signal), refreshSpend);
        },
        onDiscard: () => {
          if (workspaceId !== null) discardListFilter(workspaceId, listId);
        },
      };
    }, [store, workspaceId, listId, refreshSpend]);
  },
};
