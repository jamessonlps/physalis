import type { GoldenCandidate } from '@physalis/contracts';
import type { GoldenCandidateItem } from '@physalis/ui';

import { toFeedbackReason } from './chat';

export function toGoldenCandidateItem(candidate: GoldenCandidate): GoldenCandidateItem {
  return {
    id: candidate.id,
    state: candidate.state,
    cause: candidate.cause,
    suggestedCause: candidate.suggestedCause,
    rating: { reason: candidate.rating.reason === null ? null : toFeedbackReason(candidate.rating.reason), note: candidate.rating.note },
    conversationTitle: candidate.conversation.title,
    question: candidate.question === null ? null : candidate.question.markdown,
    answer: {
      markdown: candidate.answer.markdown,
      citations: candidate.answer.citations.map(({ n, kind, ref, title, revision, excerpt, where }) => ({ n, kind, ref, title, revision, excerpt, ...(where === null ? {} : { where }) })),
      unsupportedClaims: candidate.answer.unsupportedClaims,
      stopped: candidate.answer.status === 'stopped',
    },
    createdAt: candidate.createdAt,
    decidedAt: candidate.decidedAt,
    note: candidate.note,
  };
}
