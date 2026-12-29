import { useMemo } from 'react';

import { linkCandidates } from './selectors/task-detail';
import * as workspace from './engine/workspace';
import type { LinkCandidates, DependencyActions, DataHooks } from '../hook-types';
import { useAppState, settle } from './shared';

export function buildDependencyActions(taskId: string | undefined): DependencyActions {
  return {
    change: (change) =>
      settle(() => {
        if (change.kind === 'remove') {
          workspace.removeLink(change.id);
          return 'ok';
        }
        return taskId === undefined ? 'missing' : workspace.addLink(taskId, change.link, change.ref);
      }),
  };
}

const NO_LINK_CANDIDATES: LinkCandidates = { items: [], loading: false, error: false, hasMore: false };

function useLinkCandidates(taskRef: string | undefined, query: string): LinkCandidates {
  const state = useAppState();
  return useMemo(() => (taskRef === undefined ? NO_LINK_CANDIDATES : linkCandidates(state, taskRef, query)), [state, taskRef, query]);
}

function useDependencyActions(taskId: string | undefined): DependencyActions {
  return useMemo(() => buildDependencyActions(taskId), [taskId]);
}

export const dependencyHooks: Pick<DataHooks, 'useLinkCandidates' | 'useDependencyActions'> = { useLinkCandidates, useDependencyActions };
