import type { GoldenCandidateItem } from '@physalis/ui';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import type { GoldenDecisionResult } from '../../api/workflows/golden';
import { goldenDecisionMutation } from './golden-review';

const DECISION = { decision: 'reject', note: '' } as const;
const INPUT = { candidateId: '019a0000-0000-7000-8000-000000000a01', decision: DECISION };
const ACCEPTED: GoldenCandidateItem = {
  id: INPUT.candidateId,
  state: 'rejected',
  cause: 'search',
  suggestedCause: 'search',
  rating: { reason: 'not-found', note: null },
  conversationTitle: 'Deadlines',
  question: 'What is the deadline?',
  answer: { markdown: 'The deadline is Friday.', citations: [], unsupportedClaims: 0, stopped: false },
  createdAt: '2026-11-19T12:00:00.000Z',
  decidedAt: '2026-11-19T13:00:00.000Z',
  note: null,
};
const CANDIDATE_REJECTED: GoldenDecisionResult = { ok: false, reason: 'decided' };

async function decideWith(result: GoldenDecisionResult | Error) {
  const invalidate = vi.fn(() => Promise.resolve());
  const run = () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result));
  const observer = new MutationObserver(new QueryClient(), goldenDecisionMutation(run, invalidate));
  await observer.mutate(INPUT).catch(() => undefined);
  return invalidate;
}

describe('[web:golden-decision-reread] the queue is only re-read once the decision was written', () => {
  it('[web:golden-decision-reread] the written decision re-reads the queue', async () => {
    const invalidate = await decideWith({ ok: true, candidate: ACCEPTED });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web:golden-decision-reread] `decided`, `not-found` and failure leave the page as it is: the card keeps the error on its row', async () => {
    for (const refused of [CANDIDATE_REJECTED, { ok: false, reason: 'not-found' } as const, { ok: false, reason: 'failed', traceId: null } as const]) {
      expect(await decideWith(refused)).not.toHaveBeenCalled();
    }
    expect(await decideWith(new Error('no network'))).not.toHaveBeenCalled();
  });
});
