import {
  GoldenCandidate,
  GoldenDecisionResponse,
  GOLDEN_CANDIDATE_DECIDED,
  ListGoldenReviewOutput,
  notFound,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type GoldenDecisionInput,
  type ListGoldenReviewInput,
} from '@physalis/contracts';
import { chatMessages, chatRatings, goldenReviewQueue, items, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { goldenCauseOf, partsOf, textOf } from '../domain/chat.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { GoldenCursorKey } from '../domain/cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { decidedValues, DECIDE_GOLDEN_CANDIDATE_OPERATION, normalizeGoldenDecision, normalizeListGoldenReview } from '../domain/golden.ts';
import { assertChatPerson } from './chat-conversations.ts';
import { downloadableFileIds } from '../../files/index.ts';
import { microseconds } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const QUESTION = sql<unknown>`(
  select json_build_object('id', question.id, 'parts', question.parts)
  from chat_messages as question
  where question.workspace_id = ${chatMessages.workspaceId}
    and question.conversation_item_id = ${chatMessages.conversationItemId}
    and question.role = 'user'
    and question.seq < ${chatMessages.seq}
  order by question.seq desc
  limit 1
)`;

const CANDIDATE_COLUMNS = {
  id: goldenReviewQueue.id,
  state: goldenReviewQueue.state,
  cause: goldenReviewQueue.cause,
  decidedByActorId: goldenReviewQueue.decidedByActorId,
  decidedAt: goldenReviewQueue.decidedAt,
  note: goldenReviewQueue.note,
  createdAt: goldenReviewQueue.createdAt,
  createdStamp: microseconds(goldenReviewQueue.createdAt),
  reason: chatRatings.reason,
  ratingNote: chatRatings.note,
  answerId: chatMessages.id,
  answerStatus: chatMessages.status,
  answerParts: chatMessages.parts,
  conversationId: chatMessages.conversationItemId,
  conversationTitle: items.title,
  question: QUESTION,
};

const CandidateRow = z.object({
  id: z.uuid(),
  state: z.enum(['pending', 'accepted', 'rejected']),
  cause: z.enum(['search', 'ranking', 'context', 'reasoning', 'outdated', 'other']),
  decidedByActorId: z.uuid().nullable(),
  decidedAt: z.date().nullable(),
  note: z.string().nullable(),
  createdAt: z.date(),
  createdStamp: z.string(),
  reason: z.enum(['not_found', 'wrong_source', 'missing_context', 'wrong_reasoning', 'outdated', 'other']).nullable(),
  ratingNote: z.string().nullable(),
  answerId: z.uuid(),
  answerStatus: z.enum(['done', 'stopped']),
  answerParts: z.unknown(),
  conversationId: z.uuid(),
  conversationTitle: z.string(),
  question: z.object({ id: z.uuid(), parts: z.unknown() }).nullable(),
});
type CandidateRow = z.infer<typeof CandidateRow>;

function visibleCandidates(ctx: ExecutionContext): SQL | undefined {
  return and(eq(goldenReviewQueue.workspaceId, ctx.workspaceId), eq(chatRatings.actorId, ctx.actorId), isNull(items.deletedAt));
}

function selectCandidates(tx: Transaction, condition: SQL | undefined) {
  return tx
    .select(CANDIDATE_COLUMNS)
    .from(goldenReviewQueue)
    .innerJoin(chatRatings, and(eq(chatRatings.workspaceId, goldenReviewQueue.workspaceId), eq(chatRatings.id, goldenReviewQueue.ratingId)))
    .innerJoin(chatMessages, and(eq(chatMessages.workspaceId, chatRatings.workspaceId), eq(chatMessages.id, chatRatings.messageId)))
    .innerJoin(items, and(eq(items.workspaceId, chatMessages.workspaceId), eq(items.id, chatMessages.conversationItemId)))
    .where(condition);
}

function toCandidate(row: CandidateRow): GoldenCandidate {
  const parts = partsOf({ parts: row.answerParts });
  return GoldenCandidate.parse({
    id: row.id,
    state: row.state,
    cause: row.cause,
    suggestedCause: goldenCauseOf(row.reason),
    rating: { reason: row.reason, note: row.ratingNote },
    conversation: { id: row.conversationId, title: row.conversationTitle },
    question: row.question === null ? null : { id: row.question.id, markdown: textOf(partsOf({ parts: row.question.parts })) },
    answer: {
      id: row.answerId,
      markdown: textOf(parts),
      status: row.answerStatus,
      citations: parts.flatMap((part) => (part.type === 'citations' ? part.items : [])),
      unsupportedClaims: parts.reduce((sum, part) => (part.type === 'claims' ? sum + part.unsupported : sum), 0),
    },
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt === null ? null : row.decidedAt.toISOString(),
    decidedByActorId: row.decidedByActorId,
    note: row.note,
  });
}

async function withDownloadableFiles(tx: Transaction, ctx: ExecutionContext, candidates: readonly GoldenCandidate[]): Promise<GoldenCandidate[]> {
  const cited = candidates.flatMap((candidate) => candidate.answer.citations.flatMap((citation) => (citation.fileId === null ? [] : [citation.fileId])));
  const downloadable = await downloadableFileIds(tx, ctx, cited);
  return candidates.map((candidate) => ({
    ...candidate,
    answer: {
      ...candidate.answer,
      citations: candidate.answer.citations.map((citation) => (citation.fileId === null || downloadable.has(citation.fileId) ? citation : { ...citation, fileId: null })),
    },
  }));
}

const Total = z.object({ total: z.int().min(0) });

export function listGoldenReview(db: Database, context: ExecutionContextInput, input: ListGoldenReviewInput): Promise<ListGoldenReviewOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.goldenList, spanAttributes(ctx, FEATURES.golden), async (span) => {
    const query = normalizeListGoldenReview(input);
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      const visible = visibleCandidates(ctx);
      const [pending] = await tx
        .select({ total: count() })
        .from(goldenReviewQueue)
        .innerJoin(chatRatings, and(eq(chatRatings.workspaceId, goldenReviewQueue.workspaceId), eq(chatRatings.id, goldenReviewQueue.ratingId)))
        .innerJoin(chatMessages, and(eq(chatMessages.workspaceId, chatRatings.workspaceId), eq(chatMessages.id, chatRatings.messageId)))
        .innerJoin(items, and(eq(items.workspaceId, chatMessages.workspaceId), eq(items.id, chatMessages.conversationItemId)))
        .where(and(visible, eq(goldenReviewQueue.state, 'pending')));
      const after =
        query.after === null ? undefined : sql`(${goldenReviewQueue.createdAt}, ${goldenReviewQueue.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const rows = (
        await selectCandidates(tx, and(visible, query.state === null ? undefined : eq(goldenReviewQueue.state, query.state), after))
          .orderBy(desc(goldenReviewQueue.createdAt), desc(goldenReviewQueue.id))
          .limit(query.limit + 1)
      ).map((row) => CandidateRow.parse(row));
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, GoldenCursorKey.parse({ c: last.createdStamp, id: last.id })) : null;
      span.setAttribute(ATTRIBUTES.goldenResultCount, page.length);
      return ListGoldenReviewOutput.parse({ items: await withDownloadableFiles(tx, ctx, page.map(toCandidate)), nextCursor, pendingCount: Total.parse(pending).total });
    });
  });
}

async function lockCandidate(tx: Transaction, ctx: ExecutionContext, candidateId: string): Promise<CandidateRow> {
  const [row] = await selectCandidates(tx, and(visibleCandidates(ctx), eq(goldenReviewQueue.id, candidateId))).for('update', { of: goldenReviewQueue });
  if (row === undefined) throw new DomainFailure(notFound('golden_candidate'));
  return CandidateRow.parse(row);
}

export function decideGoldenCandidateOutcome(
  db: Database,
  context: ExecutionContextInput,
  candidateId: string,
  input: GoldenDecisionInput,
  idempotencyKey: string,
): Promise<{ response: GoldenDecisionResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.goldenDecide,
      operation: DECIDE_GOLDEN_CANDIDATE_OPERATION,
      normalize: () => normalizeGoldenDecision(candidateId, input),
      responseSchema: GoldenDecisionResponse,
      run: async (tx, ctx, request, _traceId, span) => {
        const current = await lockCandidate(tx, ctx, request.candidateId);
        if (current.state !== 'pending') throw new DomainFailure(validation([{ path: ['candidateId'], code: GOLDEN_CANDIDATE_DECIDED }]));
        const values = decidedValues(current.cause, request);
        await tx
          .update(goldenReviewQueue)
          .set({ state: values.state, cause: values.cause, decidedByActorId: ctx.actorId, decidedAt: sql`now()`, note: request.note })
          .where(and(eq(goldenReviewQueue.workspaceId, ctx.workspaceId), eq(goldenReviewQueue.id, request.candidateId)));
        span.setAttribute(ATTRIBUTES.goldenDecision, request.decision);
        span.setAttribute(ATTRIBUTES.goldenCause, values.cause);
        const [decided] = await selectCandidates(tx, and(visibleCandidates(ctx), eq(goldenReviewQueue.id, request.candidateId)));
        const [candidate] = await withDownloadableFiles(tx, ctx, [toCandidate(CandidateRow.parse(decided))]);
        return GoldenDecisionResponse.parse({ candidate });
      },
    },
    FEATURES.golden,
  );
}
