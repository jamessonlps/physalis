import { it, expect, describe } from 'vitest';
import { GOLDEN_CAUSES, GOLDEN_REVIEW_STATES, CHAT_FEEDBACK_REASONS, suggestedGoldenCause } from '@physalis/ui';
import { GOLDEN_CAUSES as API_CAUSES, GOLDEN_REVIEW_STATES as API_STATES, CHAT_FEEDBACK_REASONS as API_REASONS, GoldenCandidate } from '@physalis/contracts';

import { toGoldenCandidateItem } from './golden';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CANDIDATE_ID = id(1);

const candidate = (patch: Record<string, unknown> = {}) =>
  GoldenCandidate.parse({
    id: CANDIDATE_ID,
    state: 'pending',
    cause: 'ranking',
    suggestedCause: 'ranking',
    rating: { reason: 'wrong_source', note: 'cited the wrong one' },
    conversation: { id: id(2), title: 'How search merges' },
    question: { id: id(3), markdown: 'How does search merge?' },
    answer: {
      id: id(4),
      markdown: 'By the average [1].',
      status: 'done',
      citations: [
        { n: 1, kind: 'task', ref: 'TASK-1', title: 'Fusion', revision: 2, excerpt: 'RRF', where: 'Brain › Search' },
        { n: 2, kind: 'doc', ref: 'Search', title: 'Search', revision: 1, excerpt: 'layers', where: null },
      ],
      unsupportedClaims: 1,
    },
    createdAt: '2026-11-19T15:00:00.000Z',
    decidedAt: null,
    decidedByActorId: null,
    note: null,
    ...patch,
  });

describe('[web-api:golden-adapter] the golden set queue on the API', () => {
  it('[web-api:golden-adapter] the candidate becomes the screen item: reason with a hyphen, question as text, citation without a null where, interrupted', () => {
    expect(toGoldenCandidateItem(candidate())).toEqual({
      id: CANDIDATE_ID,
      state: 'pending',
      cause: 'ranking',
      suggestedCause: 'ranking',
      rating: { reason: 'wrong-source', note: 'cited the wrong one' },
      conversationTitle: 'How search merges',
      question: 'How does search merge?',
      answer: {
        markdown: 'By the average [1].',
        citations: [
          { n: 1, kind: 'task', ref: 'TASK-1', title: 'Fusion', revision: 2, excerpt: 'RRF', where: 'Brain › Search' },
          { n: 2, kind: 'doc', ref: 'Search', title: 'Search', revision: 1, excerpt: 'layers' },
        ],
        unsupportedClaims: 1,
        stopped: false,
      },
      createdAt: '2026-11-19T15:00:00.000Z',
      decidedAt: null,
      note: null,
    });
    const bare = toGoldenCandidateItem(candidate({ rating: { reason: null, note: null }, question: null, answer: { id: id(4), markdown: 'x', status: 'stopped', citations: [], unsupportedClaims: 0 } }));
    expect(bare).toMatchObject({ rating: { reason: null, note: null }, question: null, answer: { stopped: true, citations: [] } });
  });

  it('[web-api:chat-adjustments-citation] the queue does not open the cited file: the citation fileId is left out of the screen item', () => {
    const fileId = id(9);
    const withFile = candidate({
      answer: {
        id: id(4),
        markdown: 'It is in the contract [1].',
        status: 'done',
        citations: [{ n: 1, kind: 'file', ref: 'FILE-3', title: 'contract.pdf', revision: 1, excerpt: 'fine', where: 'Attached to TASK-1', fileId }],
        unsupportedClaims: 0,
      },
    });
    expect(withFile.answer.citations[0]?.fileId).toBe(fileId);
    expect(toGoldenCandidateItem(withFile).answer.citations).toEqual([{ n: 1, kind: 'file', ref: 'FILE-3', title: 'contract.pdf', revision: 1, excerpt: 'fine', where: 'Attached to TASK-1' }]);
  });

  it('[web-api:golden-adapter] causes, states and reasons: the contract and interface lists match, and each translated reason suggests the server cause', () => {
    expect([...GOLDEN_CAUSES]).toEqual([...API_CAUSES]);
    expect([...GOLDEN_REVIEW_STATES]).toEqual([...API_STATES]);
    expect(API_REASONS).toHaveLength(CHAT_FEEDBACK_REASONS.length);
    for (const [index, reason] of API_REASONS.entries()) {
      const item = toGoldenCandidateItem(candidate({ rating: { reason, note: null }, cause: API_CAUSES[index], suggestedCause: API_CAUSES[index] }));
      expect(item.rating.reason).toBe(CHAT_FEEDBACK_REASONS[index]);
      expect(suggestedGoldenCause(item.rating.reason)).toBe(item.suggestedCause);
    }
  });
});
