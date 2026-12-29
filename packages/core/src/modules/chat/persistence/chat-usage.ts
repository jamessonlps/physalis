import { ChatUsageOutput, type ExecutionContextInput } from '@physalis/contracts';
import { aiUsage, chatMessages, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseConversationId } from '../domain/chat.ts';
import { chatUsageOf, type ChatUsageCatalog } from '../domain/chat-usage.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { assertChatPerson, lockConversation } from './chat-conversations.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

const UsageRow = z.object({
  provider: z.string(),
  model: z.string(),
  calls: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costMicros: z.number().int(),
});

const SUM = (column: unknown) => sql<number>`coalesce(sum(${column}), 0)::float8`.mapWith(Number);

export function getChatUsage(db: Database, context: ExecutionContextInput, conversationId: string, catalog: ChatUsageCatalog): Promise<ChatUsageOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatUsage, spanAttributes(ctx, FEATURES.chat), async () => {
    const id = parseConversationId(conversationId);
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, id, false);
      const rows = await tx
        .select({
          provider: aiUsage.provider,
          model: aiUsage.model,
          calls: sql<number>`count(*)::int`.mapWith(Number),
          inputTokens: SUM(aiUsage.inputTokens),
          outputTokens: SUM(aiUsage.outputTokens),
          costMicros: SUM(aiUsage.costMicros),
        })
        .from(chatMessages)
        .innerJoin(aiUsage, and(eq(aiUsage.workspaceId, chatMessages.workspaceId), eq(aiUsage.id, chatMessages.usageId)))
        .where(and(eq(chatMessages.workspaceId, ctx.workspaceId), eq(chatMessages.conversationItemId, id), eq(aiUsage.state, 'settled')))
        .groupBy(aiUsage.provider, aiUsage.model);
      return ChatUsageOutput.parse(chatUsageOf(rows.map((row) => UsageRow.parse(row)), catalog));
    });
  });
}
