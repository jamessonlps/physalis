import { skipToken, useInfiniteQuery, useMutation } from '@tanstack/react-query';
import type { GoldenDecision } from '@physalis/ui';
import { useCallback, useMemo } from 'react';

import { keysAffectedByGoldenDecision } from '../../api/query-keys/golden';
import { decideGoldenCandidate, fetchGoldenReviewPage, type GoldenDecisionResult } from '../../api/workflows/golden';
import { queryKeys } from '../../api/query-keys/index';
import type { DataHooks, GoldenDecideResult, GoldenReviewActions, GoldenReviewData } from '../hook-types';
import { api } from '../source';
import { combine, FIRST_PAGE, requireWorkspace, success, useActiveWorkspaceId, useInvalidate } from './shared';

export function goldenDecisionMutation(run: (input: { candidateId: string; decision: GoldenDecision }) => Promise<GoldenDecisionResult>, invalidate: () => Promise<void>) {
  return {
    mutationFn: run,
    onSuccess: async (result: GoldenDecisionResult) => {
      if (result.ok) await invalidate();
    },
  };
}

export const goldenReviewHooks: Pick<DataHooks, 'useGoldenReview' | 'useGoldenReviewActions'> = {
  useGoldenReview: (state) => {
    const workspaceId = useActiveWorkspaceId();
    const found = useInfiniteQuery({
      queryKey: queryKeys.goldenReviewPages(workspaceId ?? '', state),
      queryFn: workspaceId === null ? skipToken : ({ pageParam, signal }) => fetchGoldenReviewPage(api, workspaceId, state, pageParam, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
    });
    const { fetchNextPage } = found;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo((): GoldenReviewData | null => {
      if (!found.data) return null;
      const pages = found.data.pages;
      return {
        items: pages.flatMap((page) => page.items),
        pendingCount: pages.at(-1)?.pendingCount ?? 0,
        more: { hasMore: found.hasNextPage, loading: found.isFetchingNextPage, failed: found.isFetchNextPageError, load },
      };
    }, [found.data, found.hasNextPage, found.isFetchingNextPage, found.isFetchNextPageError, load]);
    return data === null ? combine([found], () => ({ items: [], pendingCount: 0 })) : success(data);
  },
  useGoldenReviewActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const invalidate = useInvalidate(keysAffectedByGoldenDecision);
    const { mutateAsync } = useMutation(
      goldenDecisionMutation((input) => decideGoldenCandidate(api, requireWorkspace(workspaceId), input.candidateId, input.decision), invalidate),
    );
    return useMemo<GoldenReviewActions>(
      () => ({
        decide: async (candidateId, decision): Promise<GoldenDecideResult> => {
          try {
            const result = await mutateAsync({ candidateId, decision });
            return result.ok ? { ok: true } : result;
          } catch {
            return { ok: false, reason: 'failed', traceId: null };
          }
        },
      }),
      [mutateAsync],
    );
  },
};
