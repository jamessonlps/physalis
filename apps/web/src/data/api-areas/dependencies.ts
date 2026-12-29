import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { fetchLinkCandidates } from '../../api/endpoints/dependencies';
import { applyDependencyChange, LINK_CANDIDATES_DEBOUNCE_MS, linkCandidates } from '../../api/workflows/dependencies';
import { dependencyKeys, keysAffectedByLinkWrite } from '../../api/query-keys/dependency';
import type { DataHooks, DependencyActions, LinkCandidates } from '../hook-types';
import { api } from '../source';
import { NONE, useActiveWorkspaceId, useDebounced, useHierarchyIndex, useInvalidate } from './shared';

const NO_CANDIDATES: LinkCandidates = { items: NONE, loading: false, error: false, hasMore: false };

function useLinkCandidates(taskRef: string | undefined, query: string): LinkCandidates {
  const workspaceId = useActiveWorkspaceId();
  const { index } = useHierarchyIndex();
  const q = useDebounced(query, LINK_CANDIDATES_DEBOUNCE_MS);
  const candidates = useQuery({
    queryKey: dependencyKeys.candidates(workspaceId ?? '', taskRef ?? '', q),
    queryFn: workspaceId === null || taskRef === undefined ? skipToken : ({ signal }) => fetchLinkCandidates(api, workspaceId, taskRef, q, signal),
    placeholderData: (previous) => previous,
  });
  return useMemo(() => {
    if (taskRef === undefined) return NO_CANDIDATES;
    const waiting = q.trim() !== query.trim() || candidates.isPlaceholderData;
    if (candidates.data === undefined || index === null) return { items: NONE, loading: !candidates.isError, error: candidates.isError, hasMore: false };
    return {
      items: linkCandidates(candidates.data.items, index, taskRef),
      loading: waiting,
      hasMore: candidates.data.hasMore && !waiting,
      error: candidates.isError,
    };
  }, [candidates.data, candidates.isError, candidates.isPlaceholderData, index, taskRef, q, query]);
}

function useDependencyActions(taskId: string | undefined): DependencyActions {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByLinkWrite);
  const { mutateAsync: change } = useMutation({
    mutationFn: async (input: Parameters<DependencyActions['change']>[0]) => {
      if (workspaceId === null || taskId === undefined) return 'missing' as const;
      return applyDependencyChange(api, workspaceId, taskId, input);
    },
    onSettled: invalidate,
  });
  return useMemo(() => ({ change }), [change]);
}

export const dependencyHooks: Pick<DataHooks, 'useLinkCandidates' | 'useDependencyActions'> = { useLinkCandidates, useDependencyActions };
