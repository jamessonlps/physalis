import './zod-runtime.ts';
import { z } from 'zod';
import { ChatCitation, CHAT_FEEDBACK_NOTE_MAX, ChatFeedbackReason, ChatMessageId, ConversationId } from './chat.ts';
import { Cursor } from './cursor.ts';
import { ActorId } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const GOLDEN_CAUSES = ['search', 'ranking', 'context', 'reasoning', 'outdated', 'other'] as const;
export const GoldenCause = z.enum(GOLDEN_CAUSES);
export type GoldenCause = z.infer<typeof GoldenCause>;

export const GOLDEN_REVIEW_STATES = ['pending', 'accepted', 'rejected'] as const;
export const GoldenReviewState = z.enum(GOLDEN_REVIEW_STATES);
export type GoldenReviewState = z.infer<typeof GoldenReviewState>;

export const GOLDEN_DECISIONS = ['accept', 'reject'] as const;
export const GoldenDecision = z.enum(GOLDEN_DECISIONS);
export type GoldenDecision = z.infer<typeof GoldenDecision>;

export const GoldenCandidateId = z.uuid();

export const GOLDEN_PAGE_LIMIT_DEFAULT = 25;
export const GOLDEN_PAGE_LIMIT_MAX = 50;

export const GOLDEN_CANDIDATE_DECIDED = 'candidate_decided';

export const GoldenNote = z.string().trim().min(1).max(CHAT_FEEDBACK_NOTE_MAX);

export const GoldenCandidate = z.strictObject({
  id: GoldenCandidateId,
  state: GoldenReviewState,
  cause: GoldenCause,
  suggestedCause: GoldenCause,
  rating: z.strictObject({ reason: ChatFeedbackReason.nullable(), note: z.string().nullable() }),
  conversation: z.strictObject({ id: ConversationId, title: z.string().min(1) }),
  question: z.strictObject({ id: ChatMessageId, markdown: z.string() }).nullable(),
  answer: z.strictObject({
    id: ChatMessageId,
    markdown: z.string(),
    status: z.enum(['done', 'stopped']),
    citations: z.array(ChatCitation),
    unsupportedClaims: z.int().min(0),
  }),
  createdAt: IsoDateTime,
  decidedAt: IsoDateTime.nullable(),
  decidedByActorId: ActorId.nullable(),
  note: z.string().nullable(),
});
export type GoldenCandidate = z.infer<typeof GoldenCandidate>;

export const ListGoldenReviewInput = z.strictObject({
  state: GoldenReviewState.optional(),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(GOLDEN_PAGE_LIMIT_MAX).default(GOLDEN_PAGE_LIMIT_DEFAULT),
});
export type ListGoldenReviewInput = z.input<typeof ListGoldenReviewInput>;
export type ParsedListGoldenReviewInput = z.output<typeof ListGoldenReviewInput>;

export const ListGoldenReviewOutput = z.strictObject({
  items: z.array(GoldenCandidate),
  nextCursor: z.string().nullable(),
  pendingCount: z.int().min(0),
});
export type ListGoldenReviewOutput = z.infer<typeof ListGoldenReviewOutput>;

export const GoldenDecisionInput = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('accept'), cause: GoldenCause.optional(), note: GoldenNote.optional() }),
  z.strictObject({ decision: z.literal('reject'), note: GoldenNote.optional() }),
]);
export type GoldenDecisionInput = z.input<typeof GoldenDecisionInput>;
export type ParsedGoldenDecisionInput = z.output<typeof GoldenDecisionInput>;

export const GoldenDecisionResponse = z.strictObject({ candidate: GoldenCandidate });
export type GoldenDecisionResponse = z.infer<typeof GoldenDecisionResponse>;
