import type { GoldenReviewState } from '@physalis/ui';
import { useMemo, useSyncExternalStore } from 'react';

import * as goldenStore from './golden-store';
import type { GoldenReviewActions, GoldenReviewData, QueryResult, DataHooks } from '../hook-types';
import { success } from './shared';

function useGoldenReview(state: GoldenReviewState): QueryResult<GoldenReviewData> {
  const all = useSyncExternalStore(goldenStore.subscribeGolden, goldenStore.getGoldenCandidates, goldenStore.getGoldenCandidates);
  const data = useMemo(() => goldenStore.goldenTab(all, state), [all, state]);
  return success(data);
}

const GOLDEN_REVIEW_ACTIONS: GoldenReviewActions = {
  decide: (candidateId, decision) => Promise.resolve(goldenStore.decideGoldenSimulated(candidateId, decision)),
};

function useGoldenReviewActions(): GoldenReviewActions {
  return GOLDEN_REVIEW_ACTIONS;
}

export const goldenReviewHooks: Pick<DataHooks, 'useGoldenReview' | 'useGoldenReviewActions'> = { useGoldenReview, useGoldenReviewActions };
