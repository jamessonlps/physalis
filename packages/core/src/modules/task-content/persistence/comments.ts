import {
  Comment,
  CommentId,
  CreateCommentResponse,
  DeleteCommentResponse,
  forbidden,
  ListCommentsOutput,
  notFound,
  UpdateCommentResponse,
  validation,
  type CreateCommentInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type ListCommentsInput,
  TaskId,
  type UpdateCommentInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, actors, agentSessions, comments, items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import {
  ADD_COMMENT_OPERATION,
  DELETE_COMMENT_OPERATION,
  EDIT_COMMENT_OPERATION,
  commentsPage,
  normalizeAddCommentInput,
  normalizeAgentAddCommentInput,
  normalizeDeleteCommentInput,
  normalizeEditCommentInput,
  normalizeListCommentsInput,
} from '../domain/comments.ts';
import type { AddCommentResult, DeleteCommentResult, EditCommentResult } from '../domain/results.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { CommentCursorKey } from '../domain/cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, assertTaskVisible } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { locateList } from '../../hierarchy/index.ts';
import { assertTaskLocatorsInScope, executeIdempotentWrite, locateTaskBy, personWrite, taskLocatorCondition } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

const CREATED_AT_MICROSECONDS = sql<string>`to_char(${comments.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const WRITE_INSTANT = sql`clock_timestamp()`;

export const CommentRow = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  authorId: z.uuid(),
  authorKind: z.string(),
  authorName: z.string(),
  sessionId: z.uuid().nullable(),
  sessionName: z.string().nullable(),
  bodyMd: z.string(),
  createdAt: z.date(),
  editedAt: z.date().nullable(),
});
export type CommentRow = z.infer<typeof CommentRow>;

export function toComment(row: CommentRow): Comment {
  return Comment.parse({
    id: row.id,
    taskId: row.taskId,
    author: { id: row.authorId, kind: row.authorKind, name: row.authorName },
    session: row.sessionId === null ? null : { id: row.sessionId, name: row.sessionName },
    bodyMd: row.bodyMd,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt === null ? null : row.editedAt.toISOString(),
  });
}

export const COMMENT_COLUMNS = {
  id: comments.id,
  taskId: comments.itemId,
  authorId: actors.id,
  authorKind: actors.kind,
  authorName: actors.name,
  sessionId: comments.sessionId,
  sessionName: agentSessions.name,
  bodyMd: comments.bodyMd,
  createdAt: comments.createdAt,
  editedAt: comments.editedAt,
};

async function readComment(tx: Transaction, workspaceId: WorkspaceId, commentId: CommentId): Promise<Comment> {
  const [row] = await tx
    .select(COMMENT_COLUMNS)
    .from(comments)
    .innerJoin(actors, and(eq(actors.workspaceId, comments.workspaceId), eq(actors.id, comments.authorActorId)))
    .leftJoin(agentSessions, and(eq(agentSessions.workspaceId, comments.workspaceId), eq(agentSessions.id, comments.sessionId)))
    .where(and(eq(comments.workspaceId, workspaceId), eq(comments.id, commentId), isNull(comments.deletedAt)));
  return toComment(CommentRow.parse(row));
}

async function assertTaskWritable(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<TaskId> {
  const task = await locateTaskBy(tx, workspaceId, locator);
  if (task === undefined) throw new DomainFailure(notFound('task'));
  if (task.archived) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
  return task.id;
}

const TaskPlace = z.object({ id: TaskId, listId: z.uuid(), archived: z.boolean() });

async function taskPlace(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<z.infer<typeof TaskPlace>> {
  const [row] = await tx
    .select({ id: items.id, listId: tasks.listId, archived: sql<boolean>`${items.archivedAt} is not null` })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), taskLocatorCondition(locator)));
  if (row === undefined) throw new DomainFailure(notFound('task'));
  return TaskPlace.parse(row);
}

const LockedComment = z.object({ id: z.uuid(), authorActorId: z.uuid(), bodyMd: z.string() });

async function lockOwnComment(
  tx: Transaction,
  ctx: ExecutionContext,
  taskId: TaskId,
  commentId: CommentId,
): Promise<z.infer<typeof LockedComment>> {
  const [row] = await tx
    .select({ id: comments.id, authorActorId: comments.authorActorId, bodyMd: comments.bodyMd })
    .from(comments)
    .where(
      and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.id, commentId), eq(comments.itemId, taskId), isNull(comments.deletedAt)),
    )
    .for('no key update');
  if (row === undefined) throw new DomainFailure(notFound('comment'));
  const locked = LockedComment.parse(row);
  if (locked.authorActorId !== ctx.actorId) throw new DomainFailure(forbidden());
  return locked;
}

function commentActivity(
  ctx: ExecutionContext,
  traceId: string | null,
  taskId: TaskId,
  operation: string,
  commentId: CommentId,
  shape: { readonly before: boolean; readonly after: boolean },
  sessionId: string | null = null,
) {
  return {
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation,
    itemId: taskId,
    before: shape.before ? { commentId } : null,
    after: shape.after ? { commentId } : null,
    revision: null,
    traceId,
    sessionId,
  };
}

export async function listComments(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: ListCommentsInput,
): Promise<ListCommentsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.commentList, spanAttributes(ctx, FEATURES.comments), async () => {
    const query = normalizeListCommentsInput(taskId, input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const taskId = await assertTaskVisible(tx, ctx.workspaceId, query.taskId);
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, taskId);
      const page = commentsPage(taskId, query.cursor);
      const after =
        page.after === null
          ? undefined
          : sql`(${comments.createdAt}, ${comments.id}) > (${page.after.c}::timestamptz, ${page.after.id}::uuid)`;
      const rows = await tx
        .select({ ...COMMENT_COLUMNS, cursorAt: CREATED_AT_MICROSECONDS })
        .from(comments)
        .innerJoin(actors, and(eq(actors.workspaceId, comments.workspaceId), eq(actors.id, comments.authorActorId)))
        .leftJoin(agentSessions, and(eq(agentSessions.workspaceId, comments.workspaceId), eq(agentSessions.id, comments.sessionId)))
        .where(and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.itemId, taskId), isNull(comments.deletedAt), after))
        .orderBy(asc(comments.createdAt), asc(comments.id))
        .limit(query.limit + 1);
      const found = rows.slice(0, query.limit).map((row) => ({ ...CommentRow.parse(row), cursorAt: z.string().parse(row.cursorAt) }));
      const last = found.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined
          ? encodeCursor(page.queryHash, CommentCursorKey.parse({ c: last.cursorAt, id: last.id }))
          : null;
      return ListCommentsOutput.parse({ items: found.map((row) => toComment(row)), nextCursor });
    });
  });
}

export async function addCommentOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: CreateCommentInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<AddCommentResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.commentCreate,
      operation: ADD_COMMENT_OPERATION,
      normalize: () => normalizeAddCommentInput(taskId, input),
      responseSchema: CreateCommentResponse,
      run: async (tx, ctx, request, traceId) => {
        const taskId = await assertTaskWritable(tx, ctx.workspaceId, request.taskId);
        const [inserted] = await tx
          .insert(comments)
          .values({ workspaceId: ctx.workspaceId, itemId: taskId, authorActorId: ctx.actorId, bodyMd: request.bodyMd })
          .returning({ id: comments.id });
        const commentId = CommentId.parse(inserted?.id);
        await tx
          .insert(activity)
          .values(commentActivity(ctx, traceId, taskId, ADD_COMMENT_OPERATION, commentId, { before: false, after: true }));
        await enqueueIndexing(tx, indexing, ctx.workspaceId, [taskId]);
        return await readComment(tx, ctx.workspaceId, commentId);
      },
    },
    FEATURES.comments,
  );
}

export function addAgentCommentOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: CreateCommentInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AddCommentResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.add_comment,
    now,
    tokenTargets: (tx, ctx, request, scope) => assertTaskLocatorsInScope(tx, ctx.workspaceId, scope, [request.taskId]),
    span: SPAN_NAMES.commentCreate,
    feature: FEATURES.comments,
    operation: ADD_COMMENT_OPERATION,
    normalize: () => normalizeAgentAddCommentInput(taskId, input),
    hash: (request) => request,
    storedSchema: CreateCommentResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, gate, prepared: indexing }) => {
      const agent = await gate.authorize();
      const place = await taskPlace(tx, ctx.workspaceId, request.taskId);
      const taskId = place.id;
      const sessionId = await agent.charge(() => locateList(tx, ctx.workspaceId, place.listId));
      if (place.archived) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
      const [inserted] = await tx
        .insert(comments)
        .values({ workspaceId: ctx.workspaceId, itemId: taskId, authorActorId: ctx.actorId, sessionId, bodyMd: request.bodyMd })
        .returning({ id: comments.id });
      const commentId = CommentId.parse(inserted?.id);
      await tx
        .insert(activity)
        .values(commentActivity(ctx, traceId, taskId, ADD_COMMENT_OPERATION, commentId, { before: false, after: true }, sessionId));
      const response = await readComment(tx, ctx.workspaceId, commentId);
      await enqueueIndexing(tx, indexing, ctx.workspaceId, [taskId]);
      return { stored: response, fresh: response };
    },
  });
}

export async function editCommentOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  commentId: string,
  input: UpdateCommentInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<EditCommentResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.commentEdit,
      operation: EDIT_COMMENT_OPERATION,
      normalize: () => normalizeEditCommentInput(taskId, commentId, input),
      responseSchema: UpdateCommentResponse,
      run: async (tx, ctx, request, traceId) => {
        const taskId = await assertTaskWritable(tx, ctx.workspaceId, request.taskId);
        const current = await lockOwnComment(tx, ctx, taskId, request.commentId);
        if (current.bodyMd !== request.bodyMd) {
          await tx
            .update(comments)
            .set({ bodyMd: request.bodyMd, editedAt: WRITE_INSTANT })
            .where(and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.id, request.commentId)));
          await tx
            .insert(activity)
            .values(commentActivity(ctx, traceId, taskId, EDIT_COMMENT_OPERATION, request.commentId, { before: true, after: true }));
          await enqueueIndexing(tx, indexing, ctx.workspaceId, [taskId]);
        }
        return await readComment(tx, ctx.workspaceId, request.commentId);
      },
    },
    FEATURES.comments,
  );
}

export async function deleteCommentOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  commentId: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<DeleteCommentResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.commentDelete,
      operation: DELETE_COMMENT_OPERATION,
      normalize: () => normalizeDeleteCommentInput(taskId, commentId),
      responseSchema: DeleteCommentResponse,
      run: async (tx, ctx, request, traceId) => {
        const taskId = await assertTaskWritable(tx, ctx.workspaceId, request.taskId);
        await lockOwnComment(tx, ctx, taskId, request.commentId);
        await tx
          .update(comments)
          .set({ deletedAt: WRITE_INSTANT })
          .where(and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.id, request.commentId)));
        await tx
          .insert(activity)
          .values(commentActivity(ctx, traceId, taskId, DELETE_COMMENT_OPERATION, request.commentId, { before: true, after: false }));
        await enqueueIndexing(tx, indexing, ctx.workspaceId, [taskId]);
        return DeleteCommentResponse.parse({ id: request.commentId });
      },
    },
    FEATURES.comments,
  );
}
