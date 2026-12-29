import { ChatFeedback, ChatRatingResponse, notFound, validation, type ChatRateInput, type ExecutionContext, type ExecutionContextInput } from '@physalis/contracts';
import { chatMessages, chatRatings, goldenReviewQueue, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { goldenCauseOf, normalizeRating, parseChatMessageId, parseConversationId, RATE_CHAT_MESSAGE_OPERATION, UNRATE_CHAT_MESSAGE_OPERATION } from '../domain/chat.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { lockConversation } from './chat-conversations.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

async function rateableAnswer(tx: Transaction, ctx: ExecutionContext, conversationId: string, messageId: string): Promise<void> {
  await lockConversation(tx, ctx, conversationId);
  const [message] = await tx
    .select({ status: chatMessages.status })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.workspaceId, ctx.workspaceId),
        eq(chatMessages.conversationItemId, conversationId),
        eq(chatMessages.id, messageId),
        eq(chatMessages.role, 'assistant'),
      ),
    );
  if (message === undefined) throw new DomainFailure(notFound('chat_message'));
  if (message.status !== 'done' && message.status !== 'stopped') throw new DomainFailure(validation([{ path: ['messageId'], code: 'message_not_rateable' }]));
}

async function currentRating(tx: Transaction, ctx: ExecutionContext, messageId: string) {
  const [row] = await tx
    .select({ id: chatRatings.id, queueState: goldenReviewQueue.state })
    .from(chatRatings)
    .leftJoin(goldenReviewQueue, and(eq(goldenReviewQueue.workspaceId, chatRatings.workspaceId), eq(goldenReviewQueue.ratingId, chatRatings.id)))
    .where(and(eq(chatRatings.workspaceId, ctx.workspaceId), eq(chatRatings.messageId, messageId), eq(chatRatings.actorId, ctx.actorId)))
    .for('update', { of: chatRatings });
  return row;
}

async function dropPending(tx: Transaction, workspaceId: string, ratingId: string): Promise<void> {
  await tx
    .delete(goldenReviewQueue)
    .where(and(eq(goldenReviewQueue.workspaceId, workspaceId), eq(goldenReviewQueue.ratingId, ratingId), eq(goldenReviewQueue.state, 'pending')));
}

export function rateChatMessageOutcome(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  input: ChatRateInput,
  idempotencyKey: string,
): Promise<{ response: ChatRatingResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatRate,
      operation: RATE_CHAT_MESSAGE_OPERATION,
      normalize: () => normalizeRating(conversationId, messageId, input),
      responseSchema: ChatRatingResponse,
      run: async (tx, ctx, request) => {
        await rateableAnswer(tx, ctx, request.conversationId, request.messageId);
        const values = { rating: request.rating, reason: request.reason, note: request.note };
        const [rating] = await tx
          .insert(chatRatings)
          .values({ workspaceId: ctx.workspaceId, messageId: request.messageId, actorId: ctx.actorId, ...values })
          .onConflictDoUpdate({ target: [chatRatings.workspaceId, chatRatings.messageId, chatRatings.actorId], set: { ...values, updatedAt: sql`now()` } })
          .returning({ id: chatRatings.id });
        const ratingId = z.uuid().parse(rating?.id);
        if (request.rating === 'up') {
          await dropPending(tx, ctx.workspaceId, ratingId);
        } else {
          const cause = goldenCauseOf(request.reason);
          await tx
            .insert(goldenReviewQueue)
            .values({ workspaceId: ctx.workspaceId, ratingId, cause })
            .onConflictDoUpdate({
              target: [goldenReviewQueue.workspaceId, goldenReviewQueue.ratingId],
              set: { cause },
              setWhere: eq(goldenReviewQueue.state, 'pending'),
            });
        }
        return ChatRatingResponse.parse({ messageId: request.messageId, feedback: ChatFeedback.parse(values) });
      },
    },
    FEATURES.chat,
  );
}

export function unrateChatMessageOutcome(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  idempotencyKey: string,
): Promise<{ response: ChatRatingResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatUnrate,
      operation: UNRATE_CHAT_MESSAGE_OPERATION,
      normalize: () => ({ conversationId: parseConversationId(conversationId), messageId: parseChatMessageId(messageId) }),
      responseSchema: ChatRatingResponse,
      run: async (tx, ctx, request) => {
        await rateableAnswer(tx, ctx, request.conversationId, request.messageId);
        const current = await currentRating(tx, ctx, request.messageId);
        if (current !== undefined) {
          if (current.queueState === 'accepted' || current.queueState === 'rejected') throw new DomainFailure(validation([{ path: ['messageId'], code: 'rating_reviewed' }]));
          await dropPending(tx, ctx.workspaceId, current.id);
          await tx.delete(chatRatings).where(and(eq(chatRatings.workspaceId, ctx.workspaceId), eq(chatRatings.id, current.id)));
        }
        return ChatRatingResponse.parse({ messageId: request.messageId, feedback: null });
      },
    },
    FEATURES.chat,
  );
}
