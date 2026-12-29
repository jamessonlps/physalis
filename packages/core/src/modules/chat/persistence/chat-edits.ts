import {
  ActorId,
  CHAT_EDIT_CHANGED_AFTER,
  ChatDocEdit,
  ChatDocEditInput,
  ChatEditId,
  ChatEditOccurrence,
  ChatMessageId,
  ChatTaskAttachInput,
  ChatTaskEdit,
  ChatTaskEditInput,
  ChatUndoEditResponse,
  ConversationId,
  DocId,
  DocRef,
  FileRef,
  applyDocMarkdownEdit,
  docEditPayloadFits,
  notFound,
  toDocEditPayload,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type TaskOutput,
} from '@physalis/contracts';
import { activity, actors, attachments, chatDocEdits, chatMessages, chatTaskEdits, docs, items, lists, spaces, statuses, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { assertBrainAbility } from '../../ai/index.ts';
import {
  AttachmentEditAfter,
  attachmentEditChange,
  DocLinkEditAfter,
  BRAIN_ACTOR_NAME,
  BRAIN_SYSTEM_KEY,
  CHAT_ATTACH_OPERATION,
  CHAT_EDIT_DOC_OPERATION,
  CHAT_EDIT_OPERATION,
  ChatDocEditResult,
  ChatTaskAttachResult,
  ChatTaskEditResult,
  editChanges,
  fieldsStillAfter,
  statusByName,
  UNDO_CHAT_EDIT_OPERATION,
  type ChatEditOptions,
  type ChatEditTarget,
} from '../domain/chat-edit-texts.ts';
import { EDIT_DOC_OPERATION, docEditChangesNothing, enqueueDocEditOperation, readPendingDocState } from '../../docs/index.ts';
import { docReadingIsWhole } from '../domain/chat-sources.ts';
import { CREATE_TASK_OPERATION } from '../../tasks/index.ts';
import { SPAWN_OCCURRENCE_OPERATION } from '../../tasks/index.ts';
import { DomainFailure, parseOrFail, WHOLE_WORKSPACE } from '../../../shared/domain/index.ts';
import { normalizeUpdateTaskInput } from '../../tasks/index.ts';
import {
  linkableDoc,
  linkFileToOwner,
  lockFileByRef,
  lockFileRow,
  lockTaskDocLink,
  removeTaskDocLink,
  storeTaskDocLink,
  taskDocLinkRefusal,
  unlinkAttachmentFromOwner,
} from '../../task-content/index.ts';
import { assertChatPerson, lockConversation, profilePreferences } from './chat-conversations.ts';
import { docAttachmentLines, itemReferenceLines, loadChatSources } from './chat-sources.ts';
import { docInScope, enqueueIndexing, lockItemLinks, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { executeIdempotentWrite, personWrite, type WriteEffect } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { applyTaskUpdate, type TaskUpdateGate } from '../../tasks/index.ts';

const Target = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, seq: z.int().min(1).max(10) });
const IdRow = z.object({ id: z.uuid() });
const TaskTarget = z.object({ id: z.uuid(), ref: z.string(), listId: z.uuid(), localOnly: z.boolean() });
const NamedRow = z.object({ id: z.uuid(), name: z.string() });

const NO_GATE: TaskUpdateGate = { lock: () => Promise.resolve(), authorize: () => Promise.resolve(null) };

export async function ensureBrainActor(tx: Transaction, workspaceId: string): Promise<ActorId> {
  await tx
    .insert(actors)
    .values({ workspaceId, kind: 'agent', name: BRAIN_ACTOR_NAME, systemKey: BRAIN_SYSTEM_KEY })
    .onConflictDoNothing({ target: [actors.workspaceId, actors.systemKey], where: sql.raw('system_key is not null') });
  const [row] = await tx
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.systemKey, BRAIN_SYSTEM_KEY)));
  return ActorId.parse(IdRow.parse(row).id);
}

export async function assertStreamingAnswer(tx: Transaction, workspaceId: string, conversationId: string, messageId: string): Promise<void> {
  const [row] = await tx
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.workspaceId, workspaceId),
        eq(chatMessages.conversationItemId, conversationId),
        eq(chatMessages.id, messageId),
        eq(chatMessages.role, 'assistant'),
        eq(chatMessages.status, 'streaming'),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('chat_message'));
}

export async function taskByRef(tx: Transaction, workspaceId: string, ref: string, hideLocalOnly: boolean, lock?: 'share') {
  const query = tx
    .select({
      id: items.id,
      ref: items.ref,
      title: items.title,
      revision: items.revision,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      listId: tasks.listId,
      localOnly: sql<boolean>`${spaces.aiPolicy} = 'local_only'`,
    })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.ref, ref), eq(items.type, 'task'), isNull(items.deletedAt)));
  const [row] = await (lock === 'share' ? query.for('share', { of: items }) : query);
  const RowSchema = TaskTarget.extend({ title: z.string(), revision: z.int(), archived: z.boolean() });
  const task = row === undefined ? undefined : RowSchema.parse(row);
  if (task === undefined || (hideLocalOnly && task.localOnly)) throw new DomainFailure(notFound('task'));
  return task;
}

async function listStatuses(tx: Transaction, workspaceId: string, listId: string): Promise<z.infer<typeof NamedRow>[]> {
  const rows = await tx
    .select({ id: statuses.id, name: statuses.name })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.listId, listId)))
    .orderBy(asc(statuses.position), asc(statuses.id));
  return rows.map((row) => NamedRow.parse(row));
}

async function actorNames(tx: Transaction, workspaceId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: actors.id, name: actors.name })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), inArray(actors.id, [...ids])));
  return new Map(rows.map((row) => [row.id, row.name]));
}

function taskChanges(input: ChatTaskEditInput, statusId: string | undefined, personActorId: string): Record<string, unknown> {
  const { title, descriptionMd, priority, taskType, startDate, dueDate, assignee, estimateMinutes } = input.changes;
  const present = Object.entries({ title, descriptionMd, priority, taskType, startDate, dueDate, estimateMinutes }).filter(([, value]) => value !== undefined);
  return {
    ...Object.fromEntries(present),
    ...(statusId === undefined ? {} : { statusId }),
    ...(assignee === undefined ? {} : { assigneeActorId: assignee === null ? null : personActorId }),
  };
}

export function applyChatTaskEdit(
  db: Database,
  context: ExecutionContextInput,
  target: ChatEditTarget,
  input: ChatTaskEditInput,
  options: ChatEditOptions,
  indexingSource: IndexingSource | null = null,
): Promise<ChatTaskEditResult> {
  const now = options.now ?? new Date();
  return executeIdempotentWrite(db, context, `${target.messageId}:${String(target.seq)}`, {
    access: 'delegated',
    span: SPAN_NAMES.chatEditApply,
    feature: FEATURES.chat,
    operation: CHAT_EDIT_OPERATION,
    normalize: () => ({ place: parseOrFail(Target, target), edit: parseOrFail(ChatTaskEditInput, input) }),
    hash: ({ edit }) => ({ ...edit, hideLocalOnly: options.hideLocalOnly }),
    storedSchema: ChatTaskEditResult,
    prepare: () => resolveIndexingQueue(indexingSource),
    onReplay: (_stored, span) => span.setAttribute(ATTRIBUTES.chatOutcome, 'replayed'),
    admit: async (tx, ctx, { place }) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, place.conversationId);
      await assertStreamingAnswer(tx, ctx.workspaceId, place.conversationId, place.messageId);
      await assertBrainAbility(tx, ctx.workspaceId, 'edit_tasks');
      return ensureBrainActor(tx, ctx.workspaceId);
    },
    run: async ({ tx, ctx, request: { place, edit: request }, traceId, span, prepared: indexing, claimActorId: brainId }): Promise<WriteEffect<ChatTaskEditResult, ChatTaskEditResult>> => {
      const task = await taskByRef(tx, ctx.workspaceId, request.ref, options.hideLocalOnly);
      const listStatusRows = await listStatuses(tx, ctx.workspaceId, task.listId);
      const wanted = request.changes.status;
      const status = wanted === undefined ? null : statusByName(listStatusRows, wanted);
      if (wanted !== undefined && status === null) {
        span.setAttribute(ATTRIBUTES.chatOutcome, 'unknown_status');
        const refused: ChatTaskEditResult = { kind: 'unknown_status', ref: task.ref, statuses: listStatusRows.map((row) => row.name) };
        return { refuse: refused };
      }

      const update = normalizeUpdateTaskInput({ taskId: task.id, expectedRevision: request.expectedRevision, changes: taskChanges(request, status?.id, ctx.actorId) });
      const brainCtx: ExecutionContext = { workspaceId: ctx.workspaceId, actorId: brainId, ...(ctx.traceId === undefined ? {} : { traceId: ctx.traceId }) };
      const applied = await applyTaskUpdate(tx, brainCtx, update, NO_GATE, { traceId, now, indexing });
      if (applied.activityId === null) {
        const result: ChatTaskEditResult = { kind: 'unchanged', ref: task.ref, revision: applied.response.revision };
        span.setAttribute(ATTRIBUTES.chatOutcome, 'unchanged');
        return { stored: result, fresh: result };
      }

      const assignees = [applied.before.assigneeActorId, applied.after.assigneeActorId].flatMap((id) => (typeof id === 'string' ? [id] : []));
      const names = await actorNames(tx, ctx.workspaceId, assignees);
      const { locale } = await profilePreferences(tx, ctx);
      const changes = editChanges(
        applied.before,
        applied.after,
        {
          statusNames: new Map(listStatusRows.map((row) => [row.id, row.name])),
          actorNames: names,
          personActorId: ctx.actorId,
        },
        locale,
      );
      const title = applied.after.title ?? applied.current.title;
      const [row] = await tx
        .insert(chatTaskEdits)
        .values({
          title,
          changes,
          workspaceId: ctx.workspaceId,
          messageId: place.messageId,
          seq: place.seq,
          taskId: task.id,
          before: applied.before,
          after: applied.after,
          revisionAfter: applied.response.revision,
          activityId: applied.activityId,
          requestedByActorId: ctx.actorId,
        })
        .returning({ id: chatTaskEdits.id });
      const edit = ChatTaskEdit.parse({
        editId: IdRow.parse(row).id,
        taskId: task.id,
        ref: task.ref,
        title,
        changes,
        state: 'applied',
      });
      const result: ChatTaskEditResult = { kind: 'applied', edit, revision: applied.response.revision };
      span.setAttribute(ATTRIBUTES.chatResultCount, changes.length);
      span.setAttribute(ATTRIBUTES.chatOutcome, 'applied');
      return { stored: result, fresh: result };
    },
  }).then((outcome) => outcome.response);
}

export function applyChatTaskAttach(
  db: Database,
  context: ExecutionContextInput,
  target: ChatEditTarget,
  input: ChatTaskAttachInput,
  options: ChatEditOptions,
): Promise<ChatTaskAttachResult> {
  return executeIdempotentWrite(db, context, `${target.messageId}:${String(target.seq)}`, {
    access: 'delegated',
    span: SPAN_NAMES.chatEditApply,
    feature: FEATURES.chat,
    operation: CHAT_ATTACH_OPERATION,
    normalize: () => ({ place: parseOrFail(Target, target), attach: parseOrFail(ChatTaskAttachInput, input) }),
    hash: ({ attach }) => ({ ...attach, hideLocalOnly: options.hideLocalOnly }),
    storedSchema: ChatTaskAttachResult,
    prepare: () => Promise.resolve(undefined),
    onReplay: (_stored, span) => span.setAttribute(ATTRIBUTES.chatOutcome, 'replayed'),
    admit: async (tx, ctx, { place }) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, place.conversationId);
      await assertStreamingAnswer(tx, ctx.workspaceId, place.conversationId, place.messageId);
      await assertBrainAbility(tx, ctx.workspaceId, 'attach_files');
      return ensureBrainActor(tx, ctx.workspaceId);
    },
    run: async ({ tx, ctx, request: { place, attach }, traceId, span, claimActorId: brainId }): Promise<WriteEffect<ChatTaskAttachResult, ChatTaskAttachResult>> => {
      const task = await taskByRef(tx, ctx.workspaceId, attach.ref, options.hideLocalOnly, 'share');
      if (task.archived) throw new DomainFailure(validation([{ path: ['ref'], code: 'task_archived' }]));
      const file = await lockFileByRef(tx, ctx.workspaceId, attach.fileRef);
      const [readable] = file.state === 'available' ? await loadChatSources(tx, ctx, [{ ref: file.ref }], { hideLocalOnly: options.hideLocalOnly, query: null, detail: 'brief' }) : [null];
      if (readable === null) throw new DomainFailure(notFound('file'));
      const [existing] = await tx
        .select({ id: attachments.id })
        .from(attachments)
        .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.ownerItemId, task.id), eq(attachments.fileItemId, file.id), isNull(attachments.deletedAt)));
      if (existing !== undefined) {
        const result: ChatTaskAttachResult = { kind: 'already_attached', ref: task.ref, fileRef: FileRef.parse(file.ref) };
        span.setAttribute(ATTRIBUTES.chatOutcome, 'unchanged');
        return { stored: result, fresh: result };
      }
      const brainCtx: ExecutionContext = { workspaceId: ctx.workspaceId, actorId: brainId, ...(ctx.traceId === undefined ? {} : { traceId: ctx.traceId }) };
      const { attachment, activityId } = await linkFileToOwner(tx, brainCtx, {
        ownerId: task.id,
        ownerType: 'task',
        fileId: file.id,
        fileName: file.name,
        traceId,
        sessionId: null,
      });
      const { locale } = await profilePreferences(tx, ctx);
      const changes = [attachmentEditChange(file.ref, file.name, locale)];
      const [row] = await tx
        .insert(chatTaskEdits)
        .values({
          title: task.title,
          changes,
          workspaceId: ctx.workspaceId,
          messageId: place.messageId,
          seq: place.seq,
          taskId: task.id,
          before: { attachmentId: null },
          after: { attachmentId: attachment.id, fileId: file.id, fileRef: file.ref, name: file.name },
          revisionAfter: task.revision,
          activityId: z.uuid().parse(activityId),
          requestedByActorId: ctx.actorId,
        })
        .returning({ id: chatTaskEdits.id });
      const edit = ChatTaskEdit.parse({
        editId: IdRow.parse(row).id,
        taskId: task.id,
        ref: task.ref,
        title: task.title,
        changes,
        state: 'applied',
      });
      const result: ChatTaskAttachResult = { kind: 'applied', edit };
      span.setAttribute(ATTRIBUTES.chatResultCount, 1);
      span.setAttribute(ATTRIBUTES.chatOutcome, 'applied');
      return { stored: result, fresh: result };
    },
  }).then((outcome) => outcome.response);
}

const DocTarget = z.object({ id: DocId, ref: DocRef, title: z.string(), archived: z.boolean() });

export function applyChatDocEdit(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  target: ChatEditTarget,
  input: ChatDocEditInput,
  options: ChatEditOptions,
): Promise<ChatDocEditResult> {
  return executeIdempotentWrite(db, context, `${target.messageId}:${String(target.seq)}`, {
    access: 'delegated',
    span: SPAN_NAMES.chatEditApply,
    feature: FEATURES.chat,
    operation: CHAT_EDIT_DOC_OPERATION,
    normalize: () => ({ place: parseOrFail(Target, target), edit: parseOrFail(ChatDocEditInput, input) }),
    hash: ({ edit }) => ({ ...edit, hideLocalOnly: options.hideLocalOnly }),
    storedSchema: ChatDocEditResult,
    prepare: () => jobQueue(),
    onReplay: (_stored, span) => span.setAttribute(ATTRIBUTES.chatOutcome, 'replayed'),
    admit: async (tx, ctx, { place }) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, place.conversationId);
      await assertStreamingAnswer(tx, ctx.workspaceId, place.conversationId, place.messageId);
      await assertBrainAbility(tx, ctx.workspaceId, 'edit_docs');
      return ensureBrainActor(tx, ctx.workspaceId);
    },
    run: async ({ tx, ctx, request: { place, edit }, traceId, span, prepared: queue, claimActorId: brainId }): Promise<WriteEffect<ChatDocEditResult, ChatDocEditResult>> => {
      const [found] = await tx
        .select({
          id: items.id,
          ref: items.ref,
          title: items.title,
          archived: sql<boolean>`${items.archivedAt} is not null`,
        })
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(
          and(
            eq(items.workspaceId, ctx.workspaceId),
            eq(items.ref, edit.ref),
            eq(items.type, 'doc'),
            isNull(items.deletedAt),
            docInScope(ctx.workspaceId, { roots: WHOLE_WORKSPACE, hideLocalOnly: options.hideLocalOnly }),
          ),
        )
        .for('no key update', { of: items });
      if (found === undefined) throw new DomainFailure(notFound('doc'));
      const doc = DocTarget.parse(found);
      if (doc.archived) throw new DomainFailure(validation([{ path: ['ref'], code: 'doc_archived' }]));

      const payload = toDocEditPayload(edit);
      if (!docEditPayloadFits(payload)) {
        span.setAttribute(ATTRIBUTES.chatOutcome, 'too_big');
        return { refuse: { kind: 'too_big', ref: doc.ref } };
      }
      const { projectionMd, effectiveMd } = await readPendingDocState(tx, ctx.workspaceId, doc.id);
      if (payload.mode === 'replace_doc') {
        const attachments = await docAttachmentLines(tx, ctx.workspaceId, doc.id);
        const references = await itemReferenceLines(tx, ctx.workspaceId, doc.id, 'doc', options.hideLocalOnly);
        if (!docReadingIsWhole(projectionMd, attachments, references) || !docReadingIsWhole(effectiveMd, attachments, references)) {
          span.setAttribute(ATTRIBUTES.chatOutcome, 'rewrite_too_long');
          return { refuse: { kind: 'rewrite_too_long', ref: doc.ref } };
        }
      }
      const applied = applyDocMarkdownEdit(effectiveMd, payload);
      if (!applied.ok) {
        span.setAttribute(ATTRIBUTES.chatOutcome, applied.code);
        return { refuse: { kind: applied.code, ref: doc.ref } };
      }
      if (docEditChangesNothing(effectiveMd, applied.markdown)) {
        span.setAttribute(ATTRIBUTES.chatOutcome, 'unchanged');
        const result: ChatDocEditResult = { kind: 'unchanged', ref: doc.ref, title: doc.title };
        return { stored: result, fresh: result };
      }

      const operationId = await enqueueDocEditOperation(tx, queue, {
        workspaceId: ctx.workspaceId,
        docItemId: doc.id,
        actorId: brainId,
        sessionId: null,
        key: `${place.messageId}:${String(place.seq)}`,
        payload,
        traceId,
      });
      const [written] = await tx
        .insert(activity)
        .values({
          workspaceId: ctx.workspaceId,
          actorId: brainId,
          operation: EDIT_DOC_OPERATION,
          itemId: doc.id,
          before: null,
          after: { operationId },
          revision: null,
          traceId,
          sessionId: null,
        })
        .returning({ id: activity.id });
      const [card] = await tx
        .insert(chatDocEdits)
        .values({
          workspaceId: ctx.workspaceId,
          messageId: place.messageId,
          seq: place.seq,
          docItemId: doc.id,
          title: doc.title,
          operationId,
          activityId: IdRow.parse(written).id,
          requestedByActorId: ctx.actorId,
        })
        .returning({ id: chatDocEdits.id });
      const cardOut = ChatDocEdit.parse({
        editId: IdRow.parse(card).id,
        docId: doc.id,
        ref: doc.ref,
        title: doc.title,
        docState: 'active',
        edit: { status: 'pending' },
        undo: null,
      });
      const result: ChatDocEditResult = { kind: 'queued', ref: doc.ref, title: doc.title, operationId, edit: cardOut };
      span.setAttribute(ATTRIBUTES.chatResultCount, 1);
      span.setAttribute(ATTRIBUTES.chatOutcome, 'applied');
      return { stored: result, fresh: result };
    },
  }).then((outcome) => outcome.response);
}

const EditRow = z.object({
  taskId: z.uuid(),
  ref: z.string(),
  title: z.string(),
  changes: z.unknown(),
  before: z.record(z.string(), z.unknown()),
  after: z.record(z.string(), z.unknown()),
  activityId: z.uuid(),
  state: z.enum(['applied', 'undone']),
  undoOccurrence: z.unknown(),
  taskDeleted: z.boolean(),
  taskArchived: z.boolean(),
});
type EditRow = z.infer<typeof EditRow>;

const UndoTarget = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, editId: ChatEditId });

const OccurrenceRow = z.object({ id: z.uuid(), ref: z.string(), title: z.string(), revision: z.int(), archived: z.boolean(), deleted: z.boolean(), createdActivityId: z.uuid().nullable() });
const ArchivedRow = z.object({ revision: z.int().min(2), archivedAt: z.date() });

function editOf(editId: string, row: EditRow, state: 'applied' | 'undone', occurrence: ChatEditOccurrence | null): ChatTaskEdit {
  return ChatTaskEdit.parse({ editId, taskId: row.taskId, ref: row.ref, title: row.title, changes: row.changes, state, ...(occurrence === null ? {} : { occurrence }) });
}

async function editOccurrence(tx: Transaction, workspaceId: string, row: EditRow): Promise<z.infer<typeof OccurrenceRow> | null> {
  const found = await tx.execute(sql`
    select o.id, o.ref, o.title, o.revision, o.archived_at is not null as archived, o.deleted_at is not null as deleted,
      (select c.id from ${activity} c where c.workspace_id = o.workspace_id and c.item_id = o.id and c.operation = ${CREATE_TASK_OPERATION} order by c.created_at, c.id limit 1) as "createdActivityId"
    from ${activity} e
    join ${activity} s on s.workspace_id = e.workspace_id and s.item_id = e.item_id and s.actor_id = e.actor_id and s.created_at = e.created_at
      and s.operation = ${SPAWN_OCCURRENCE_OPERATION}
    join ${items} o on o.workspace_id = s.workspace_id and o.id = (s.after->>'taskId')::uuid
    where e.workspace_id = ${workspaceId} and e.id = ${row.activityId}
    for update of o`);
  const [occurrence] = found.rows;
  if (occurrence === undefined) return null;
  const parsed = OccurrenceRow.parse(occurrence);
  return parsed.deleted ? null : parsed;
}

async function undoOccurrence(tx: Transaction, ctx: ExecutionContext, row: EditRow, traceId: string | null, indexing: IndexingQueue | null): Promise<ChatEditOccurrence | null> {
  const occurrence = await editOccurrence(tx, ctx.workspaceId, row);
  if (occurrence === null) return null;
  const base = { taskId: occurrence.id, ref: occurrence.ref, title: occurrence.title };
  if (occurrence.revision !== 1 || occurrence.archived) return ChatEditOccurrence.parse({ ...base, outcome: 'kept' });
  const [archived] = await tx
    .update(items)
    .set({ archivedAt: sql`now()`, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, occurrence.id)))
    .returning({ revision: items.revision, archivedAt: items.archivedAt });
  const done = ArchivedRow.parse(archived);
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: UNDO_CHAT_EDIT_OPERATION,
    itemId: occurrence.id,
    before: { archivedAt: null },
    after: { archivedAt: done.archivedAt.toISOString() },
    revision: done.revision,
    compensatedActivityId: occurrence.createdActivityId,
    traceId,
    sessionId: null,
  });
  await tx
    .update(tasks)
    .set({ recurrenceSpawnedTaskId: null })
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.itemId, row.taskId), eq(tasks.recurrenceSpawnedTaskId, occurrence.id)));
  await enqueueIndexing(tx, indexing, ctx.workspaceId, [occurrence.id]);
  return ChatEditOccurrence.parse({ ...base, outcome: 'archived' });
}

async function undoDocLinkEdit(tx: Transaction, ctx: ExecutionContext, row: EditRow, after: DocLinkEditAfter, editId: string, traceId: string | null): Promise<void> {
  const changedAfter = () => new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_CHANGED_AFTER }]));
  const task = { id: row.taskId, ref: row.ref };
  const origin = { sessionId: null, compensatedActivityId: row.activityId };
  await lockItemLinks(tx, ctx.workspaceId, [row.taskId, after.docId]);
  if (after.linked) {
    if ((await lockTaskDocLink(tx, ctx.workspaceId, row.taskId, after.docLinkId)) === undefined) throw changedAfter();
    await removeTaskDocLink(tx, ctx, traceId, task, after.docLinkId, origin);
    return;
  }
  const doc = await linkableDoc(tx, ctx.workspaceId, after.docId);
  if (doc === undefined || (await taskDocLinkRefusal(tx, ctx.workspaceId, row.taskId, doc.id)) === 'already_linked') throw changedAfter();
  await storeTaskDocLink(tx, ctx, traceId, task, doc, origin);
}

export function undoChatTaskEdit(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  editId: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
  now: Date = new Date(),
): Promise<{ response: ChatUndoEditResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatEditUndo,
      operation: UNDO_CHAT_EDIT_OPERATION,
      normalize: () => parseOrFail(UndoTarget, { conversationId, messageId, editId }),
      responseSchema: ChatUndoEditResponse,
      run: async (tx, ctx, request, traceId, span) => {
        await lockConversation(tx, ctx, request.conversationId);
        const [stored] = await tx
          .select({
            taskId: chatTaskEdits.taskId,
            ref: items.ref,
            title: chatTaskEdits.title,
            changes: chatTaskEdits.changes,
            before: chatTaskEdits.before,
            after: chatTaskEdits.after,
            activityId: chatTaskEdits.activityId,
            state: chatTaskEdits.state,
            undoOccurrence: chatTaskEdits.undoOccurrence,
            taskDeleted: sql<boolean>`${items.deletedAt} is not null`,
            taskArchived: sql<boolean>`${items.archivedAt} is not null`,
          })
          .from(chatTaskEdits)
          .innerJoin(chatMessages, and(eq(chatMessages.workspaceId, chatTaskEdits.workspaceId), eq(chatMessages.id, chatTaskEdits.messageId)))
          .innerJoin(items, and(eq(items.workspaceId, chatTaskEdits.workspaceId), eq(items.id, chatTaskEdits.taskId)))
          .where(
            and(
              eq(chatTaskEdits.workspaceId, ctx.workspaceId),
              eq(chatTaskEdits.id, request.editId),
              eq(chatTaskEdits.messageId, request.messageId),
              eq(chatMessages.conversationItemId, request.conversationId),
            ),
          )
          .for('update', { of: chatTaskEdits });
        if (stored === undefined) throw new DomainFailure(notFound('chat_message'));
        const row = EditRow.parse(stored);
        if (row.state === 'undone') {
          span.setAttribute(ATTRIBUTES.chatOutcome, 'already_undone');
          const kept = row.undoOccurrence === null ? null : ChatEditOccurrence.parse(row.undoOccurrence);
          return ChatUndoEditResponse.parse({ edit: editOf(request.editId, row, 'undone', kept) });
        }
        const attached = AttachmentEditAfter.safeParse(row.after);
        if (attached.success) {
          if (row.taskDeleted) throw new DomainFailure(notFound('task'));
          if (row.taskArchived) throw new DomainFailure(validation([{ path: ['editId'], code: 'task_archived' }]));
          await lockFileRow(tx, ctx.workspaceId, attached.data.fileId);
          const [active] = await tx
            .select({ id: attachments.id })
            .from(attachments)
            .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.id, attached.data.attachmentId), eq(attachments.ownerItemId, row.taskId), isNull(attachments.deletedAt)))
            .for('update');
          if (active === undefined) throw new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_CHANGED_AFTER }]));
          await unlinkAttachmentFromOwner(tx, ctx, {
            ownerId: row.taskId,
            ownerType: 'task',
            attachmentId: attached.data.attachmentId,
            fileId: attached.data.fileId,
            fileName: attached.data.name,
            traceId,
            sessionId: null,
            compensatedActivityId: row.activityId,
          });
          await tx
            .update(chatTaskEdits)
            .set({ state: 'undone', undoneAt: sql`now()` })
            .where(and(eq(chatTaskEdits.workspaceId, ctx.workspaceId), eq(chatTaskEdits.id, request.editId)));
          span.setAttribute(ATTRIBUTES.chatOutcome, 'undone');
          span.setAttribute(ATTRIBUTES.chatResultCount, 1);
          return ChatUndoEditResponse.parse({ edit: editOf(request.editId, row, 'undone', null) });
        }
        const docLinked = DocLinkEditAfter.safeParse(row.after);
        if (docLinked.success) {
          if (row.taskDeleted) throw new DomainFailure(notFound('task'));
          if (row.taskArchived) throw new DomainFailure(validation([{ path: ['editId'], code: 'task_archived' }]));
          await undoDocLinkEdit(tx, ctx, row, docLinked.data, request.editId, traceId);
          await tx
            .update(chatTaskEdits)
            .set({ state: 'undone', undoneAt: sql`now()` })
            .where(and(eq(chatTaskEdits.workspaceId, ctx.workspaceId), eq(chatTaskEdits.id, request.editId)));
          span.setAttribute(ATTRIBUTES.chatOutcome, 'undone');
          span.setAttribute(ATTRIBUTES.chatResultCount, 1);
          return ChatUndoEditResponse.parse({ edit: editOf(request.editId, row, 'undone', null) });
        }
        const update = normalizeUpdateTaskInput({ taskId: row.taskId, expectedRevision: 1, changes: row.before });
        const indexing = await resolveIndexingQueue(indexingSource);
        const expect = (current: TaskOutput) => {
          if (!fieldsStillAfter(current, row.after)) throw new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_CHANGED_AFTER }]));
        };
        await applyTaskUpdate(tx, ctx, update, NO_GATE, { traceId, now, indexing, compensatedActivityId: row.activityId, expect });
        const occurrence = await undoOccurrence(tx, ctx, row, traceId, indexing);
        await tx
          .update(chatTaskEdits)
          .set({ state: 'undone', undoneAt: sql`now()`, undoOccurrence: occurrence })
          .where(and(eq(chatTaskEdits.workspaceId, ctx.workspaceId), eq(chatTaskEdits.id, request.editId)));
        span.setAttribute(ATTRIBUTES.chatOutcome, 'undone');
        span.setAttribute(ATTRIBUTES.chatResultCount, Object.keys(row.before).length);
        return ChatUndoEditResponse.parse({ edit: editOf(request.editId, row, 'undone', occurrence) });
      },
    },
    FEATURES.chat,
  );
}
