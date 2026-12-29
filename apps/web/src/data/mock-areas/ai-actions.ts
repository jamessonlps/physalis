import type { FilterAi, TaskAi } from '@physalis/ui';
import { useMemo, useSyncExternalStore } from 'react';

import * as aiStore from './ai-actions-store';
import type { DataHooks } from '../hook-types';

function useAiState() {
  return useSyncExternalStore(aiStore.subscribeAi, aiStore.getAiState, aiStore.getAiState);
}

function useTaskAi(taskId: string | undefined): TaskAi | undefined {
  const ai = useAiState();
  return useMemo(() => {
    if (taskId === undefined) return undefined;
    const current = aiStore.taskAiOf(ai, taskId);
    return {
      description: current.description,
      subtasks: current.subtasks,
      onGenerate: (kind) => {
        aiStore.generateForTask(taskId, kind);
      },
      onDiscard: (kind) => {
        aiStore.discardForTask(taskId, kind);
      },
    };
  }, [ai, taskId]);
}

function useFilterAi(listId: string): FilterAi {
  const ai = useAiState();
  return useMemo(() => {
    const current = aiStore.filterAiOf(ai, listId);
    return {
      run: current.run,
      phrase: current.phrase,
      onGenerate: (phrase) => {
        aiStore.generateFilter(listId, phrase);
      },
      onDiscard: () => {
        aiStore.discardFilter(listId);
      },
    };
  }, [ai, listId]);
}

export const aiActionHooks: Pick<DataHooks, 'useTaskAi' | 'useFilterAi'> = { useTaskAi, useFilterAi };
