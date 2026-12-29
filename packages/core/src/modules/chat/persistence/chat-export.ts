import { ChatExportInput, ChatExportOutput, type ExecutionContextInput } from '@physalis/contracts';
import { type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { parseConversationId } from '../domain/chat.ts';
import { chatExportNames, chatMarkdown, type ChatModelLabel } from '../domain/chat-markdown.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { assertChatPerson, lockConversation, messageOutputs, profilePreferences, readMessages } from './chat-conversations.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export function exportChatConversation(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  input: { readonly format: string },
  options: { readonly modelLabel?: ChatModelLabel } = {},
): Promise<ChatExportOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatExport, spanAttributes(ctx, FEATURES.chat), async () => {
    const id = parseConversationId(conversationId);
    parseOrFail(ChatExportInput, input);
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      const conversation = await lockConversation(tx, ctx, id, false);
      const messages = await messageOutputs(tx, ctx, await readMessages(tx, ctx.workspaceId, id));
      const { timeZone, locale } = await profilePreferences(tx, ctx);
      const first = messages[0];
      const startedAt = first === undefined ? conversation.createdAt : new Date(first.createdAt);
      return ChatExportOutput.parse({
        markdown: chatMarkdown({ title: conversation.title, timeZone, locale, messages, ...(options.modelLabel === undefined ? {} : { modelLabel: options.modelLabel }) }),
        ...chatExportNames(conversation.title, startedAt, timeZone, locale),
      });
    });
  });
}
