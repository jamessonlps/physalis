import {
  CHAT_EDIT_CHANGED_AFTER,
  ChatDocAction,
  ChatDocActionId,
  ChatDocActionKind,
  ChatDocLifecycleInput,
  ChatDocListItem,
  ChatListDocsInput,
  ChatMessageId,
  ChatUndoDocActionResponse,
  ConversationId,
  DocRef,
  notFound,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { activity, chatDocActions, chatMessages, docs, items, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { assertBrainAbility } from '../../ai/index.ts';
import { locationInScope } from '../../hierarchy/index.ts';
import {
  actionStates,
  cardStateOf,
  CHAT_DOC_ACTION_OPERATION,
  ChatDocActionResult,
  ChatDocLifecycleState,
  docLifecycleState,
  INVERSE_DOC_ACTION,
  UNDO_CHAT_DOC_ACTION_OPERATION,
} from '../domain/chat-doc-actions.ts';
import type { ChatEditOptions, ChatEditTarget } from '../domain/chat-edit-texts.ts';
import {
  ARCHIVE_DOC_OPERATION,
  archiveDocInTransaction,
  assertDocInReach,
  DELETE_DOC_OPERATION,
  deleteDocInTransaction,
  docTrashDaysLeft,
  normalizeRestoreDocInput,
  resolveDocCloseQueue,
  RESTORE_DOC_FROM_TRASH_OPERATION,
  RESTORE_DOC_OPERATION,
  restoreDocFromTrashInTransaction,
  restoreDocInTransaction,
  type DocLifecycleDone,
  type DocLifecycleWriter,
} from '../../docs/index.ts';
import { DomainFailure, parseContext, parseOrFail, WHOLE_WORKSPACE } from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  docInScope,
  executeIdempotentWrite,
  FEATURES,
  inTransaction,
  personWrite,
  resolveIndexingQueue,
  spanAttributes,
  type IndexingQueue,
  type IndexingSource,
  type Transaction,
  type WriteEffect,
} from '../../../shared/persistence/index.ts';
import type { JobQueue, JobQueueSource } from '../../../queue/index.ts';
import { assertChatPerson, lockConversation } from './chat-conversations.ts';
import { assertStreamingAnswer, ensureBrainActor } from './chat-edits.ts';

const Target = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, seq: z.int().min(1).max(10) });
const IdRow = z.object({ id: z.uuid() });

const LIFECYCLE_OPERATIONS = [ARCHIVE_DOC_OPERATION, DELETE_DOC_OPERATION, RESTORE_DOC_OPERATION, RESTORE_DOC_FROM_TRASH_OPERATION];

interface Queues {
  readonly close: JobQueue | null;
  readonly indexing: IndexingQueue | null;
}

function runAction(tx: Transaction, action: ChatDocActionKind, writer: DocLifecycleWriter, doc: string, queues: Queues): Promise<DocLifecycleDone<{ readonly id: string; readonly ref: string }>> {
  const request = normalizeRestoreDocInput(doc);
  switch (action) {
    case 'archive':
      return archiveDocInTransaction(tx, writer, request, queues.close);
    case 'delete':
      return deleteDocInTransaction(tx, writer, request, queues.close);
    case 'restore':
      return restoreDocInTransaction(tx, writer, request, queues.indexing);
    case 'restore_from_trash':
      return restoreDocFromTrashInTransaction(tx, writer, request, queues.indexing);
  }
}

async function resolveQueues(jobQueue: JobQueueSource, indexingSource: IndexingSource | null): Promise<Queues> {
  return { close: await resolveDocCloseQueue(jobQueue), indexing: await resolveIndexingQueue(indexingSource) };
}

const DocTitle = z.object({ id: z.uuid(), title: z.string() });

export function applyChatDocAction(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  target: ChatEditTarget,
  input: { readonly ref: string; readonly action: ChatDocActionKind },
  options: ChatEditOptions,
  indexingSource: IndexingSource | null = null,
): Promise<ChatDocActionResult> {
  return executeIdempotentWrite(db, context, `${target.messageId}:${String(target.seq)}`, {
    access: 'delegated',
    span: SPAN_NAMES.chatEditApply,
    feature: FEATURES.chat,
    operation: CHAT_DOC_ACTION_OPERATION,
    normalize: () => ({ place: parseOrFail(Target, target), ref: parseOrFail(ChatDocLifecycleInput, { ref: input.ref }).ref, action: parseOrFail(ChatDocActionKind, input.action) }),
    hash: ({ ref, action }) => ({ ref, action, hideLocalOnly: options.hideLocalOnly }),
    storedSchema: ChatDocActionResult,
    prepare: () => resolveQueues(jobQueue, indexingSource),
    onReplay: (_stored, span) => span.setAttribute(ATTRIBUTES.chatOutcome, 'replayed'),
    admit: async (tx, ctx, { place }) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, place.conversationId);
      await assertStreamingAnswer(tx, ctx.workspaceId, place.conversationId, place.messageId);
      await assertBrainAbility(tx, ctx.workspaceId, 'archive_docs');
      return ensureBrainActor(tx, ctx.workspaceId);
    },
    run: async ({ tx, ctx, request: { place, ref, action }, traceId, span, prepared: queues, claimActorId: brainId }): Promise<WriteEffect<ChatDocActionResult, ChatDocActionResult>> => {
      await assertDocInReach(tx, ctx.workspaceId, { roots: WHOLE_WORKSPACE, hideLocalOnly: options.hideLocalOnly }, { by: 'ref', ref: DocRef.parse(ref) });
      const brainCtx: ExecutionContext = { workspaceId: ctx.workspaceId, actorId: brainId, ...(ctx.traceId === undefined ? {} : { traceId: ctx.traceId }) };
      const done = await runAction(tx, action, { ctx: brainCtx, traceId, sessionId: null }, ref, queues);
      const states = actionStates(action, done.archived);
      const [found] = await tx.select({ id: items.id, title: items.title }).from(items).where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, done.response.id)));
      const doc = DocTitle.parse(found);
      const [written] = await tx
        .select({ id: activity.id })
        .from(activity)
        .where(and(eq(activity.workspaceId, ctx.workspaceId), eq(activity.itemId, doc.id), eq(activity.actorId, brainId), inArray(activity.operation, LIFECYCLE_OPERATIONS)))
        .orderBy(desc(activity.createdAt), desc(activity.id))
        .limit(1);
      const [row] = await tx
        .insert(chatDocActions)
        .values({
          workspaceId: ctx.workspaceId,
          messageId: place.messageId,
          seq: place.seq,
          docId: doc.id,
          action,
          stateBefore: states.before,
          stateAfter: states.after,
          title: doc.title,
          activityId: IdRow.parse(written).id,
          requestedByActorId: ctx.actorId,
        })
        .returning({ id: chatDocActions.id });
      const card = ChatDocAction.parse({
        actionId: IdRow.parse(row).id,
        docId: doc.id,
        ref: done.response.ref,
        title: doc.title,
        action,
        state: 'applied',
        docState: cardStateOf(states.after),
      });
      const result: ChatDocActionResult = { kind: 'applied', action: card };
      span.setAttribute(ATTRIBUTES.chatResultCount, 1);
      span.setAttribute(ATTRIBUTES.chatOutcome, 'applied');
      return { stored: result, fresh: result };
    },
  }).then((outcome) => outcome.response);
}

const ActionRow = z.object({
  docId: z.uuid(),
  ref: DocRef,
  title: z.string(),
  action: ChatDocActionKind,
  stateAfter: ChatDocLifecycleState,
  activityId: z.uuid(),
  state: z.enum(['applied', 'undone']),
  archived: z.boolean(),
  deleted: z.boolean(),
});
type ActionRow = z.infer<typeof ActionRow>;

const UndoTarget = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, actionId: ChatDocActionId });

function actionOf(actionId: string, row: ActionRow, state: 'applied' | 'undone'): ChatDocAction {
  return ChatDocAction.parse({
    actionId,
    docId: row.docId,
    ref: row.ref,
    title: row.title,
    action: row.action,
    state,
    docState: cardStateOf(docLifecycleState(row.archived, row.deleted)),
  });
}

export function undoChatDocAction(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  actionId: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<{ response: ChatUndoDocActionResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatEditUndo,
      operation: UNDO_CHAT_DOC_ACTION_OPERATION,
      normalize: () => parseOrFail(UndoTarget, { conversationId, messageId, actionId }),
      responseSchema: ChatUndoDocActionResponse,
      run: async (tx, ctx, request, traceId, span) => {
        await lockConversation(tx, ctx, request.conversationId);
        const [stored] = await tx
          .select({
            docId: chatDocActions.docId,
            ref: items.ref,
            title: chatDocActions.title,
            action: chatDocActions.action,
            stateAfter: chatDocActions.stateAfter,
            activityId: chatDocActions.activityId,
            state: chatDocActions.state,
            archived: sql<boolean>`${items.archivedAt} is not null`,
            deleted: sql<boolean>`${items.deletedAt} is not null`,
          })
          .from(chatDocActions)
          .innerJoin(chatMessages, and(eq(chatMessages.workspaceId, chatDocActions.workspaceId), eq(chatMessages.id, chatDocActions.messageId)))
          .innerJoin(items, and(eq(items.workspaceId, chatDocActions.workspaceId), eq(items.id, chatDocActions.docId)))
            .where(
            and(
              eq(chatDocActions.workspaceId, ctx.workspaceId),
              eq(chatDocActions.id, request.actionId),
              eq(chatDocActions.messageId, request.messageId),
              eq(chatMessages.conversationItemId, request.conversationId),
            ),
          )
          .for('update', { of: chatDocActions });
        if (stored === undefined) throw new DomainFailure(notFound('chat_message'));
        const row = ActionRow.parse(stored);
        if (row.state === 'undone') {
          span.setAttribute(ATTRIBUTES.chatOutcome, 'already_undone');
          return ChatUndoDocActionResponse.parse({ action: actionOf(request.actionId, row, 'undone') });
        }
        const [later] = await tx
          .select({ id: activity.id })
          .from(activity)
          .where(
            and(
              eq(activity.workspaceId, ctx.workspaceId),
              eq(activity.itemId, row.docId),
              inArray(activity.operation, LIFECYCLE_OPERATIONS),
              sql`${activity.createdAt} > (select a.created_at from activity a where a.workspace_id = ${ctx.workspaceId} and a.id = ${row.activityId})`,
            ),
          )
          .limit(1);
        if (later !== undefined || docLifecycleState(row.archived, row.deleted) !== row.stateAfter) {
          throw new DomainFailure(validation([{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }]));
        }
        const queues = await resolveQueues(jobQueue, indexingSource);
        const done = await runAction(tx, INVERSE_DOC_ACTION[row.action], { ctx, traceId, sessionId: null }, row.docId, queues);
        await tx
          .update(chatDocActions)
          .set({ state: 'undone', undoneAt: sql`now()` })
          .where(and(eq(chatDocActions.workspaceId, ctx.workspaceId), eq(chatDocActions.id, request.actionId)));
        const after = actionStates(INVERSE_DOC_ACTION[row.action], done.archived).after;
        span.setAttribute(ATTRIBUTES.chatOutcome, 'undone');
        span.setAttribute(ATTRIBUTES.chatResultCount, 1);
        return ChatUndoDocActionResponse.parse({
          action: actionOf(request.actionId, { ...row, archived: after === 'archived' || after === 'archived_trash', deleted: after === 'trash' || after === 'archived_trash' }, 'undone'),
        });
      },
    },
    FEATURES.chat,
  );
}

const ListedRow = z.object({ ref: DocRef, title: z.string(), updatedAt: z.date(), archivedAt: z.date().nullable(), deletedAt: z.date().nullable(), now: z.coerce.date() });

export async function listChatDocs(db: Database, context: ExecutionContextInput, input: ChatListDocsInput, options: { readonly hideLocalOnly: boolean }): Promise<ChatDocListItem[]> {
  const ctx = parseContext(context);
  const query = parseOrFail(ChatListDocsInput, input);
  return withSpan(SPAN_NAMES.docList, spanAttributes(ctx, FEATURES.chat), () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = { roots: WHOLE_WORKSPACE, hideLocalOnly: options.hideLocalOnly } as const;
      const location = query.location;
      if (location !== undefined && !(await locationInScope(tx, ctx.workspaceId, scope, location))) throw new DomainFailure(notFound(location.kind));
      const place =
        location === undefined
          ? undefined
          : location.kind === 'space'
            ? eq(docs.spaceId, location.id)
            : location.kind === 'folder'
              ? eq(docs.folderId, location.id)
              : eq(docs.listId, location.id);
      const inState =
        query.state === 'active'
          ? and(isNull(items.deletedAt), isNull(items.archivedAt))
          : query.state === 'archived'
            ? and(isNull(items.deletedAt), isNotNull(items.archivedAt))
            : isNotNull(items.deletedAt);
      const text = query.query;
      const matches = text === undefined ? undefined : or(ilike(items.title, `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`), eq(sql`upper(${items.ref})`, text.toUpperCase()));
      const rows = await tx
        .select({ ref: items.ref, title: items.title, updatedAt: items.updatedAt, archivedAt: items.archivedAt, deletedAt: items.deletedAt, now: sql<Date>`now()` })
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.type, 'doc'), inState, matches, place, docInScope(ctx.workspaceId, scope)))
        .orderBy(...(query.order === 'manual' ? [asc(docs.position), asc(items.id)] : [desc(items.updatedAt), asc(items.id)]))
        .limit(query.limit);
      return rows.map((found) => {
        const row = ListedRow.parse(found);
        return ChatDocListItem.parse({
          ref: row.ref,
          title: row.title,
          state: query.state,
          updatedAt: row.updatedAt.toISOString(),
          archivedAt: row.archivedAt?.toISOString() ?? null,
          deletedAt: row.deletedAt?.toISOString() ?? null,
          daysLeft: row.deletedAt === null ? null : docTrashDaysLeft(row.deletedAt, row.now),
        });
      });
    }),
  );
}
