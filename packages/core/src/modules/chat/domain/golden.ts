import {
  GoldenCandidateId,
  GoldenDecisionInput,
  ListGoldenReviewInput,
  type GoldenCause,
  type GoldenDecision,
  type GoldenReviewState,
} from '@physalis/contracts';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { GoldenCursorKey } from './cursor.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';

export const LIST_GOLDEN_REVIEW_OPERATION = 'list_golden_review';
export const DECIDE_GOLDEN_CANDIDATE_OPERATION = 'decide_golden_candidate';

export type NormalizedGoldenList = {
  readonly state: GoldenReviewState | null;
  readonly limit: number;
  readonly after: GoldenCursorKey | null;
  readonly queryHash: string;
};

export function normalizeListGoldenReview(value: unknown): NormalizedGoldenList {
  const parsed = parseOrFail(ListGoldenReviewInput, value);
  const state = parsed.state ?? null;
  const queryHash = requestHash(LIST_GOLDEN_REVIEW_OPERATION, { state });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, GoldenCursorKey);
  return { state, limit: parsed.limit, after, queryHash };
}

export type NormalizedGoldenDecision = {
  readonly candidateId: string;
  readonly decision: GoldenDecision;
  readonly cause: GoldenCause | null;
  readonly note: string | null;
};

export function normalizeGoldenDecision(candidateId: string, input: unknown): NormalizedGoldenDecision {
  const id = parseOrFail(GoldenCandidateId, candidateId, ['candidateId']);
  const parsed = parseOrFail(GoldenDecisionInput, input);
  const cause = parsed.decision === 'accept' ? (parsed.cause ?? null) : null;
  return { candidateId: id, decision: parsed.decision, cause, note: parsed.note ?? null };
}

export function decidedValues(current: GoldenCause, decision: NormalizedGoldenDecision): { readonly state: Exclude<GoldenReviewState, 'pending'>; readonly cause: GoldenCause } {
  if (decision.decision === 'reject') return { state: 'rejected', cause: current };
  return { state: 'accepted', cause: decision.cause ?? current };
}
