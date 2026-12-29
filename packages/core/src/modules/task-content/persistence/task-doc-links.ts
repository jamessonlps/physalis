import {
  ADD_LINK_OPERATION,
  CREATE_TASK_DOC_LINK_OPERATION,
  CreateTaskDocLinkResponse,
  DELETE_TASK_DOC_LINK_OPERATION,
  DeleteTaskLinkResponse,
  DocLocation,
  LinkId,
  notFound,
  ReferencedDoc,
  REMOVE_LINK_OPERATION,
  validation,
  type CreateTaskDocLinkInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { docs, items, links, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { findTask, FEATURES, lockItemLinks, personWrite, type Transaction } from '../../../shared/persistence/index.ts';
import type { CreateTaskDocLinkResult, DeleteTaskDocLinkResult } from '../domain/results.ts';
import { normalizeCreateTaskDocLinkInput, taskDocLinkRefusalOf, type TaskDocLinkRefusal } from '../domain/task-doc-links.ts';
import { normalizeDeleteTaskLinkInput } from '../domain/task-links.ts';
import { writeLinkActivity } from './task-links.ts';

const DocEndRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});
const CountRow = z.object({ total: z.int() });
const LinkRow = z.object({ id: LinkId, docId: z.uuid() });
const RefRow = z.object({ ref: z.string() });

function referencedDocOf(row: z.infer<typeof DocEndRow>): ReferencedDoc {
  const location =
    row.spaceId !== null ? { kind: 'space', id: row.spaceId } : row.folderId !== null ? { kind: 'folder', id: row.folderId } : { kind: 'list', id: row.listId };
  return ReferencedDoc.parse({ kind: 'doc', id: row.id, ref: row.ref, title: row.title, location: DocLocation.parse(location) });
}

export async function linkableDoc(tx: Transaction, workspaceId: WorkspaceId, docId: string): Promise<ReferencedDoc | undefined> {
  const [row] = await tx
    .select({ id: items.id, ref: items.ref, title: items.title, spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.id, docId), eq(items.type, 'doc'), isNull(items.deletedAt), isNull(items.archivedAt)));
  return row === undefined ? undefined : referencedDocOf(DocEndRow.parse(row));
}

function taskDocLinks(workspaceId: WorkspaceId) {
  return and(
    eq(links.workspaceId, workspaceId),
    eq(links.category, 'manual'),
    eq(links.kind, 'related'),
    sql`exists (select 1 from items doc_end where doc_end.workspace_id = ${links.workspaceId} and doc_end.id = ${links.toItemId} and doc_end.type = 'doc')`,
  );
}

async function countLinks(tx: Transaction, condition: ReturnType<typeof taskDocLinks>, excluded: readonly string[]): Promise<number> {
  const [row] = await tx
    .select({ total: sql<number>`(count(*))::int` })
    .from(links)
    .where(and(condition, excluded.length === 0 ? undefined : notInArray(links.id, [...excluded])));
  return CountRow.parse(row).total;
}

export interface PendingTaskDocLink {
  readonly taskId: string;
  readonly docId: string;
}

export async function taskDocLinkRefusal(
  tx: Transaction,
  workspaceId: WorkspaceId,
  taskId: string,
  docId: string,
  excluded: readonly string[] = [],
  added: readonly PendingTaskDocLink[] = [],
): Promise<TaskDocLinkRefusal | null> {
  const [pair] = await tx
    .select({ id: links.id })
    .from(links)
    .where(
      and(
        eq(links.workspaceId, workspaceId),
        eq(links.category, 'manual'),
        sql`least(${links.fromItemId}, ${links.toItemId}) = least(${taskId}::uuid, ${docId}::uuid)`,
        sql`greatest(${links.fromItemId}, ${links.toItemId}) = greatest(${taskId}::uuid, ${docId}::uuid)`,
        excluded.length === 0 ? undefined : notInArray(links.id, [...excluded]),
      ),
    )
    .limit(1);
  return taskDocLinkRefusalOf({
    alreadyLinked: pair !== undefined,
    docsOfTask: (await countLinks(tx, and(taskDocLinks(workspaceId), eq(links.fromItemId, taskId)), excluded)) + added.filter((link) => link.taskId === taskId).length,
    tasksOfDoc: (await countLinks(tx, and(taskDocLinks(workspaceId), eq(links.toItemId, docId)), excluded)) + added.filter((link) => link.docId === docId).length,
  });
}

export async function insertTaskDocLink(tx: Transaction, ctx: ExecutionContext, taskId: string, docId: string): Promise<LinkId> {
  const [created] = await tx
    .insert(links)
    .values({ workspaceId: ctx.workspaceId, fromItemId: taskId, toItemId: docId, kind: 'related', category: 'manual', authorActorId: ctx.actorId })
    .onConflictDoNothing()
    .returning({ id: links.id });
  if (created === undefined) throw issue('already_linked', 'docId');
  return LinkId.parse(created.id);
}

function issue(code: string, path: string): DomainFailure {
  return new DomainFailure(validation([{ path: [path], code }]));
}

export function createTaskDocLinkOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: CreateTaskDocLinkInput,
  idempotencyKey: string,
): Promise<CreateTaskDocLinkResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskLinksAdd,
      operation: CREATE_TASK_DOC_LINK_OPERATION,
      normalize: () => normalizeCreateTaskDocLinkInput(taskId, input),
      responseSchema: CreateTaskDocLinkResponse,
      run: async (tx, ctx, request, traceId) => {
        await lockItemLinks(tx, ctx.workspaceId, [request.taskId, request.docId]);
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
        const doc = await linkableDoc(tx, ctx.workspaceId, request.docId);
        if (doc === undefined) throw new DomainFailure(notFound('doc'));

        const { linkId } = await storeTaskDocLink(tx, ctx, traceId, task, doc);
        return CreateTaskDocLinkResponse.parse({ id: linkId, taskId: task.id, doc });
      },
    },
    FEATURES.links,
  );
}

export async function storeTaskDocLink(
  tx: Transaction,
  ctx: ExecutionContext,
  traceId: string | null,
  task: { readonly id: string; readonly ref: string },
  doc: { readonly id: string; readonly ref: string },
  origin: { readonly sessionId: string | null; readonly compensatedActivityId?: string } = { sessionId: null },
): Promise<{ readonly linkId: LinkId; readonly activityId: string }> {
  const refusal = await taskDocLinkRefusal(tx, ctx.workspaceId, task.id, doc.id);
  if (refusal !== null) throw issue(refusal, 'docId');
  const linkId = await insertTaskDocLink(tx, ctx, task.id, doc.id);
  const activityId = await writeLinkActivity(tx, ctx, traceId, ADD_LINK_OPERATION, { linkId, relation: 'related', task, other: { id: doc.id, ref: doc.ref, kind: 'doc' } }, origin);
  return { linkId, activityId };
}

export async function lockTaskDocLinkOfPair(tx: Transaction, workspaceId: WorkspaceId, taskId: string, docId: string): Promise<LinkId | undefined> {
  const [row] = await tx
    .select({ id: links.id })
    .from(links)
    .where(and(eq(links.fromItemId, taskId), eq(links.toItemId, docId), taskDocLinks(workspaceId)))
    .for('update');
  return row === undefined ? undefined : LinkRow.pick({ id: true }).parse(row).id;
}

export async function lockTaskDocLink(tx: Transaction, workspaceId: WorkspaceId, taskId: string, linkId: string): Promise<{ readonly id: LinkId; readonly docId: string } | undefined> {
  const [row] = await tx
    .select({ id: links.id, docId: links.toItemId })
    .from(links)
    .where(and(eq(links.id, linkId), eq(links.fromItemId, taskId), taskDocLinks(workspaceId)))
    .for('update');
  return row === undefined ? undefined : LinkRow.parse(row);
}

export async function removeTaskDocLink(
  tx: Transaction,
  ctx: ExecutionContext,
  traceId: string | null,
  task: { readonly id: string; readonly ref: string },
  linkId: string,
  origin: { readonly sessionId: string | null; readonly compensatedActivityId?: string } = { sessionId: null },
  canSee?: (doc: ReferencedDoc) => Promise<boolean>,
): Promise<{ readonly linkId: LinkId; readonly docId: string; readonly docRef: string; readonly activityId: string }> {
  const found = await lockTaskDocLink(tx, ctx.workspaceId, task.id, linkId);
  if (found === undefined) throw new DomainFailure(notFound('link'));
  let docRef: string;
  if (canSee === undefined) {
    const [docRow] = await tx
      .select({ ref: items.ref })
      .from(items)
      .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, found.docId)));
    docRef = RefRow.parse(docRow).ref;
  } else {
    const doc = await linkableDoc(tx, ctx.workspaceId, found.docId);
    if (doc === undefined || !(await canSee(doc))) throw new DomainFailure(notFound('link'));
    docRef = doc.ref;
  }
  await tx.delete(links).where(and(eq(links.workspaceId, ctx.workspaceId), eq(links.id, found.id)));
  const activityId = await writeLinkActivity(tx, ctx, traceId, REMOVE_LINK_OPERATION, { linkId: found.id, relation: 'related', task, other: { id: found.docId, ref: docRef, kind: 'doc' } }, origin);
  return { linkId: found.id, docId: found.docId, docRef, activityId };
}

export function deleteTaskDocLinkOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  linkId: string,
  idempotencyKey: string,
): Promise<DeleteTaskDocLinkResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskLinksRemove,
      operation: DELETE_TASK_DOC_LINK_OPERATION,
      normalize: () => normalizeDeleteTaskLinkInput(taskId, linkId),
      responseSchema: DeleteTaskLinkResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
        const removed = await removeTaskDocLink(tx, ctx, traceId, task, request.linkId);
        return DeleteTaskLinkResponse.parse({ id: removed.linkId });
      },
    },
    FEATURES.links,
  );
}
