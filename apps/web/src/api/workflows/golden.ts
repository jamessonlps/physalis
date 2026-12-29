import type { GoldenCandidateItem, GoldenDecisionFailure, GoldenDecision } from '@physalis/ui';
import { GOLDEN_PAGE_LIMIT_DEFAULT, ListGoldenReviewOutput, GoldenDecisionResponse, type GoldenReviewState } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { decisionBody } from '../endpoints/golden';
import { toGoldenCandidateItem } from '../mappers/golden';

export interface GoldenReviewPage {
  items: GoldenCandidateItem[];
  nextCursor: string | null;
  pendingCount: number;
}

export async function fetchGoldenReviewPage(
  client: ApiClient,
  workspaceId: string,
  state: GoldenReviewState,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<GoldenReviewPage> {
  const page = await client.read({
    path: workspacePath(workspaceId, 'golden-review'),
    query: { state, cursor, limit: GOLDEN_PAGE_LIMIT_DEFAULT },
    schema: ListGoldenReviewOutput,
    ...withSignal(signal),
  });
  return { items: page.items.map(toGoldenCandidateItem), nextCursor: page.nextCursor, pendingCount: page.pendingCount };
}

export type GoldenDecisionResult =
  | { ok: true; candidate: GoldenCandidateItem }
  | { ok: false; reason: Exclude<GoldenDecisionFailure, 'failed'> }
  | { ok: false; reason: 'failed'; traceId: string | null };

export async function decideGoldenCandidate(client: ApiClient, workspaceId: string, candidateId: string, decision: GoldenDecision): Promise<GoldenDecisionResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'golden-review', candidateId, 'decision'),
      body: decisionBody(decision),
      schema: GoldenDecisionResponse,
    });
    return { ok: true, candidate: toGoldenCandidateItem(response.candidate) };
  } catch (error) {
    if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
    if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
    if (error.kind === 'validation' && error.issues.some((issue) => issue.code === 'candidate_decided')) return { ok: false, reason: 'decided' };
    return { ok: false, reason: 'failed', traceId: error.traceId };
  }
}
