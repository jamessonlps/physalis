import {
  ChatMessageId,
  ChatTaskDocLinkInput,
  ChatTaskEdit,
  ConversationId,
  DocRef,
  notFound,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { chatTaskEdits, docs, items, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { assertBrainAbility } from '../../ai/index.ts';
import {
  CHAT_LINK_DOC_OPERATION,
  CHAT_UNLINK_DOC_OPERATION,
  ChatDocLinkResult,
  docLinkEditChange,
  type ChatEditOptions,
  type ChatEditTarget,
} from '../domain/chat-edit-texts.ts';
import { lockTaskDocLinkOfPair, removeTaskDocLink, storeTaskDocLink, taskDocLinkRefusal } from '../../task-content/index.ts';
import { DomainFailure, parseOrFail, WHOLE_WORKSPACE } from '../../../shared/domain/index.ts';
import { docInScope, executeIdempotentWrite, FEATURES, lockItemLinks, type Transaction, type WriteEffect } from '../../../shared/persistence/index.ts';
import { assertChatPerson, lockConversation, profilePreferences } from './chat-conversations.ts';
import { assertStreamingAnswer, ensureBrainActor, taskByRef } from './chat-edits.ts';

const Target = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, seq: z.int().min(1).max(10) });
const IdRow = z.object({ id: z.uuid() });
const DocRow = z.object({ id: z.uuid(), ref: DocRef, title: z.string(), archived: z.boolean() });

async function docByRef(tx: Transaction, workspaceId: string, ref: string, hideLocalOnly: boolean) {
  const [row] = await tx
    .select({ id: items.id, ref: items.ref, title: items.title, archived: sql<boolean>`${items.archivedAt} is not null` })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, workspaceId),
        eq(items.ref, ref),
        eq(items.type, 'doc'),
        isNull(items.deletedAt),
        docInScope(workspaceId, { roots: WHOLE_WORKSPACE, hideLocalOnly }),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('doc'));
  return DocRow.parse(row);
}

async function lockedPair(tx: Transaction, workspaceId: WorkspaceId, input: ChatTaskDocLinkInput, hideLocalOnly: boolean) {
  const first = await taskByRef(tx, workspaceId, input.ref, hideLocalOnly);
  const firstDoc = await docByRef(tx, workspaceId, input.docRef, hideLocalOnly);
  await lockItemLinks(tx, workspaceId, [first.id, firstDoc.id]);
  const task = await taskByRef(tx, workspaceId, input.ref, hideLocalOnly);
  const doc = await docByRef(tx, workspaceId, input.docRef, hideLocalOnly);
  if (task.archived) throw new DomainFailure(validation([{ path: ['ref'], code: 'task_archived' }]));
  if (doc.archived) throw new DomainFailure(validation([{ path: ['docRef'], code: 'doc_archived' }]));
  return { task, doc };
}

function chatDocLinkWrite(
  db: Database,
  context: ExecutionContextInput,
  target: ChatEditTarget,
  input: ChatTaskDocLinkInput,
  options: ChatEditOptions,
  linking: boolean,
): Promise<ChatDocLinkResult> {
  return executeIdempotentWrite(db, context, `${target.messageId}:${String(target.seq)}`, {
    access: 'delegated',
    span: SPAN_NAMES.chatEditApply,
    feature: FEATURES.chat,
    operation: linking ? CHAT_LINK_DOC_OPERATION : CHAT_UNLINK_DOC_OPERATION,
    normalize: () => ({ place: parseOrFail(Target, target), link: parseOrFail(ChatTaskDocLinkInput, input) }),
    hash: ({ link }) => ({ ...link, hideLocalOnly: options.hideLocalOnly }),
    storedSchema: ChatDocLinkResult,
    prepare: () => Promise.resolve(undefined),
    onReplay: (_stored, span) => span.setAttribute(ATTRIBUTES.chatOutcome, 'replayed'),
    admit: async (tx, ctx, { place }) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, place.conversationId);
      await assertStreamingAnswer(tx, ctx.workspaceId, place.conversationId, place.messageId);
      await assertBrainAbility(tx, ctx.workspaceId, 'edit_tasks');
      return ensureBrainActor(tx, ctx.workspaceId);
    },
    run: async ({ tx, ctx, request: { place, link }, traceId, span, claimActorId: brainId }): Promise<WriteEffect<ChatDocLinkResult, ChatDocLinkResult>> => {
      const { task, doc } = await lockedPair(tx, ctx.workspaceId, link, options.hideLocalOnly);
      const brainCtx: ExecutionContext = { workspaceId: ctx.workspaceId, actorId: brainId, ...(ctx.traceId === undefined ? {} : { traceId: ctx.traceId }) };
      let linkId: string;
      let activityId: string;
      if (linking) {
        if ((await taskDocLinkRefusal(tx, ctx.workspaceId, task.id, doc.id)) === 'already_linked') {
          const result: ChatDocLinkResult = { kind: 'already_linked', ref: task.ref, docRef: doc.ref };
          span.setAttribute(ATTRIBUTES.chatOutcome, 'unchanged');
          return { stored: result, fresh: result };
        }
        ({ linkId, activityId } = await storeTaskDocLink(tx, brainCtx, traceId, task, doc));
      } else {
        const existing = await lockTaskDocLinkOfPair(tx, ctx.workspaceId, task.id, doc.id);
        if (existing === undefined) {
          const result: ChatDocLinkResult = { kind: 'not_linked', ref: task.ref, docRef: doc.ref };
          span.setAttribute(ATTRIBUTES.chatOutcome, 'unchanged');
          return { stored: result, fresh: result };
        }
        const removed = await removeTaskDocLink(tx, brainCtx, traceId, task, existing);
        linkId = removed.linkId;
        activityId = removed.activityId;
      }
      const { locale } = await profilePreferences(tx, ctx);
      const changes = [docLinkEditChange(linking, doc.ref, doc.title, locale)];
      const shape = { docLinkId: linkId, docId: doc.id, docRef: doc.ref };
      const [row] = await tx
        .insert(chatTaskEdits)
        .values({
          title: task.title,
          changes,
          workspaceId: ctx.workspaceId,
          messageId: place.messageId,
          seq: place.seq,
          taskId: task.id,
          before: { ...shape, linked: !linking },
          after: { ...shape, linked: linking },
          revisionAfter: task.revision,
          activityId,
          requestedByActorId: ctx.actorId,
        })
        .returning({ id: chatTaskEdits.id });
      const edit = ChatTaskEdit.parse({ editId: IdRow.parse(row).id, taskId: task.id, ref: task.ref, title: task.title, changes, state: 'applied' });
      const result: ChatDocLinkResult = { kind: 'applied', edit };
      span.setAttribute(ATTRIBUTES.chatResultCount, 1);
      span.setAttribute(ATTRIBUTES.chatOutcome, 'applied');
      return { stored: result, fresh: result };
    },
  }).then((outcome) => outcome.response);
}

export function applyChatDocLink(db: Database, context: ExecutionContextInput, target: ChatEditTarget, input: ChatTaskDocLinkInput, options: ChatEditOptions): Promise<ChatDocLinkResult> {
  return chatDocLinkWrite(db, context, target, input, options, true);
}

export function applyChatDocUnlink(db: Database, context: ExecutionContextInput, target: ChatEditTarget, input: ChatTaskDocLinkInput, options: ChatEditOptions): Promise<ChatDocLinkResult> {
  return chatDocLinkWrite(db, context, target, input, options, false);
}
