import type { GoldenReviewState } from '@physalis/contracts';

import { queryKeys } from './index';

export const goldenKeys = {
  all: (workspaceId: string) => queryKeys.goldenReview(workspaceId),
  list: (workspaceId: string, state: GoldenReviewState) => queryKeys.goldenReviewPages(workspaceId, state),
};

export function keysAffectedByGoldenDecision(workspaceId: string): (readonly unknown[])[] {
  return [goldenKeys.all(workspaceId)];
}
