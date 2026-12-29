import { m } from '@physalis/i18n';

import { CHAT_FEEDBACK_REASON_LABEL, type ChatCitation, type ChatFeedbackReason } from './chat';
import { formatDateTime, lowerFirst } from './format';

export const GOLDEN_CAUSES = ['search', 'ranking', 'context', 'reasoning', 'outdated', 'other'] as const;
export type GoldenCause = (typeof GOLDEN_CAUSES)[number];

export const GOLDEN_REVIEW_STATES = ['pending', 'accepted', 'rejected'] as const;
export type GoldenReviewState = (typeof GOLDEN_REVIEW_STATES)[number];

export const GOLDEN_CAUSE_LABEL: Record<GoldenCause, string> = {
  search: m.goldenSet.causeSearch,
  ranking: m.goldenSet.causeRanking,
  context: m.goldenSet.causeContext,
  reasoning: m.goldenSet.causeReasoning,
  outdated: m.goldenSet.causeOutdated,
  other: m.goldenSet.causeOther,
};

const REASON_OF_CAUSE: Record<GoldenCause, ChatFeedbackReason> = {
  search: 'not-found',
  ranking: 'wrong-source',
  context: 'missing-context',
  reasoning: 'wrong-reasoning',
  outdated: 'outdated',
  other: 'other',
};

const CAUSE_OF_REASON: Record<ChatFeedbackReason, GoldenCause> = {
  'not-found': 'search',
  'wrong-source': 'ranking',
  'missing-context': 'context',
  'wrong-reasoning': 'reasoning',
  outdated: 'outdated',
  other: 'other',
};

export function suggestedGoldenCause(reason: ChatFeedbackReason | null): GoldenCause {
  return reason === null ? 'other' : CAUSE_OF_REASON[reason];
}

export function goldenCauseOptionLabel(cause: GoldenCause, suggested: GoldenCause): string {
  const base = m.goldenSet.causeOption({ cause: GOLDEN_CAUSE_LABEL[cause], reason: lowerFirst(CHAT_FEEDBACK_REASON_LABEL[REASON_OF_CAUSE[cause]]) });
  return cause === suggested ? m.goldenSet.causeOptionSuggested({ option: base }) : base;
}

export const GOLDEN_TAB_LABEL: Record<GoldenReviewState, string> = {
  pending: m.goldenSet.tabPending,
  accepted: m.goldenSet.tabAccepted,
  rejected: m.goldenSet.tabRejected,
};

export const GOLDEN_STATE_LABEL: Record<GoldenReviewState, string> = {
  pending: m.goldenSet.statePending,
  accepted: m.goldenSet.stateAccepted,
  rejected: m.goldenSet.stateRejected,
};

export interface GoldenCandidateItem {
  id: string;
  state: GoldenReviewState;
  cause: GoldenCause;
  suggestedCause: GoldenCause;
  rating: { reason: ChatFeedbackReason | null; note: string | null };
  conversationTitle: string;
  question: string | null;
  answer: {
    markdown: string;
    citations: ChatCitation[];
    unsupportedClaims: number;
    stopped: boolean;
  };
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
}

export type GoldenDecision = { decision: 'accept'; cause: GoldenCause; note: string } | { decision: 'reject'; note: string };

export type GoldenDecisionFailure = 'decided' | 'not-found' | 'failed';

export function goldenDecisionErrorText(failure: GoldenDecisionFailure, traceId: string | null = null): string {
  if (failure === 'decided') return m.goldenSet.decisionDecided;
  if (failure === 'not-found') return m.goldenSet.decisionNotFound;
  return traceId === null ? m.goldenSet.decisionFailed : `${m.goldenSet.decisionFailed} ${m.common.traceId({ traceId })}`;
}

export function goldenPendingSummary(count: number): string {
  if (count === 0) return m.goldenSet.nothingToReview;
  return m.goldenSet.pendingCount({ count });
}

export function unsupportedClaimsText(count: number): string | null {
  if (count === 0) return null;
  return m.goldenSet.unsupportedClaims({ count });
}

export function goldenDecidedText(item: Pick<GoldenCandidateItem, 'state' | 'decidedAt'>): string | null {
  if (item.state === 'pending' || item.decidedAt === null) return null;
  const date = formatDateTime(item.decidedAt);
  return item.state === 'accepted' ? m.goldenSet.acceptedByYou({ date }) : m.goldenSet.rejectedByYou({ date });
}

export function goldenReasonText(reason: ChatFeedbackReason | null): string {
  return reason === null ? m.goldenSet.noReason : CHAT_FEEDBACK_REASON_LABEL[reason];
}

export const GOLDEN_EMPTY: Record<GoldenReviewState, { title: string; description: string }> = {
  pending: {
    title: m.goldenSet.nothingToReview,
    description: m.goldenSet.emptyPendingDescription,
  },
  accepted: {
    title: m.goldenSet.emptyAcceptedTitle,
    description: m.goldenSet.emptyAcceptedDescription,
  },
  rejected: {
    title: m.goldenSet.emptyRejectedTitle,
    description: m.goldenSet.emptyRejectedDescription,
  },
};
