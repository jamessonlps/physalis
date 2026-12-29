import {
  CHAT_EDIT_ALREADY_UNDONE,
  CHAT_EDIT_NOT_APPLIED,
  ChatDocEditId,
  ChatMessageId,
  ChatUndoDocEditResponse,
  ConversationId,
  DocId,
  DocOperationId,
  notFound,
  validation,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { activity, chatDocEdits, chatMessages, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { docEditRevertOutcome, UNDO_CHAT_DOC_EDIT_OPERATION } from '../domain/chat-doc-edits.ts';
import { enqueueDocOperationUndo, lockDoc, planSessionRevert, readOperationRevertInput } from '../../docs/index.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { FEATURES, personWrite, type Transaction } from '../../../shared/persistence/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { lockConversation } from './chat-conversations.ts';
import { docEditCards, docEditOf, parseDocEditCardRow, type DocEditCardRow } from './chat-doc-edit-cards.ts';

const UndoTarget = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, editId: ChatDocEditId });
type UndoTarget = z.infer<typeof UndoTarget>;
const IdRow = z.object({ id: z.uuid() });

const refused = (code: string) => new DomainFailure(validation([{ path: ['editId'], code }]));

async function lockedCard(tx: Transaction, workspaceId: string, request: UndoTarget): Promise<DocEditCardRow> {
  const [found] = await docEditCards(tx)
    .innerJoin(chatMessages, and(eq(chatMessages.workspaceId, chatDocEdits.workspaceId), eq(chatMessages.id, chatDocEdits.messageId)))
    .where(
      and(
        eq(chatDocEdits.workspaceId, workspaceId),
        eq(chatDocEdits.id, request.editId),
        eq(chatDocEdits.messageId, request.messageId),
        eq(chatMessages.conversationItemId, request.conversationId),
      ),
    )
    .for('update', { of: chatDocEdits });
  if (found === undefined) throw new DomainFailure(notFound('chat_message'));
  return parseDocEditCardRow(found);
}

export function undoChatDocEdit(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  editId: string,
  idempotencyKey: string,
): Promise<{ response: ChatUndoDocEditResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatEditUndo,
      operation: UNDO_CHAT_DOC_EDIT_OPERATION,
      normalize: () => parseOrFail(UndoTarget, { conversationId, messageId, editId }),
      responseSchema: ChatUndoDocEditResponse,
      run: async (tx, ctx, request, traceId, span) => {
        await lockConversation(tx, ctx, request.conversationId);
        const row = await lockedCard(tx, ctx.workspaceId, request);
        if (row.state === 'undone') {
          span.setAttribute(ATTRIBUTES.chatOutcome, CHAT_EDIT_ALREADY_UNDONE);
          throw refused(CHAT_EDIT_ALREADY_UNDONE);
        }
        const docItemId = DocId.parse(row.docId);
        await lockDoc(tx, ctx.workspaceId, { by: 'id', id: docItemId });
        if (docEditOf(row).edit.status !== 'applied') {
          span.setAttribute(ATTRIBUTES.chatOutcome, CHAT_EDIT_NOT_APPLIED);
          throw refused(CHAT_EDIT_NOT_APPLIED);
        }
        const operationId = DocOperationId.parse(row.operationId);
        const { working, operations } = await readOperationRevertInput(tx, { workspaceId: ctx.workspaceId, docItemId, operationId });
        const outcome = docEditRevertOutcome(
          planSessionRevert(
            working.map((block) => block.fingerprint),
            operations,
          ),
        );
        if (outcome.kind === 'refuse') {
          span.setAttribute(ATTRIBUTES.chatOutcome, outcome.code);
          throw refused(outcome.code);
        }
        const queue = await jobQueue();
        const undoOperationId = await enqueueDocOperationUndo(tx, queue, { workspaceId: ctx.workspaceId, docItemId, actorId: ctx.actorId, operationId, traceId });
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: UNDO_CHAT_DOC_EDIT_OPERATION,
          itemId: docItemId,
          before: { operationId },
          after: { operationId: undoOperationId },
          revision: null,
          traceId,
          sessionId: null,
          compensatedActivityId: row.activityId,
        });
        const [updated] = await tx
          .update(chatDocEdits)
          .set({
            state: 'undone',
            undoneAt: sql`now()`,
            undoOperationId,
            undoneByActorId: ctx.actorId,
            restoredCount: outcome.restored,
            keptCount: outcome.kept,
          })
          .where(and(eq(chatDocEdits.workspaceId, ctx.workspaceId), eq(chatDocEdits.id, request.editId)))
          .returning({ id: chatDocEdits.id });
        IdRow.parse(updated);
        span.setAttribute(ATTRIBUTES.chatOutcome, 'undone');
        span.setAttribute(ATTRIBUTES.chatResultCount, 1);
        return ChatUndoDocEditResponse.parse({
          edit: docEditOf({ ...row, state: 'undone', restoredCount: outcome.restored, keptCount: outcome.kept, undoApplied: false, undoError: null }),
        });
      },
    },
    FEATURES.chat,
  );
}
