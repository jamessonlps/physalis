import {
  ADD_LINK_OPERATION,
  CREATE_TASK_LINK_OPERATION,
  CreateTaskLinkInput,
  CreateTaskLinkResponse,
  DELETE_TASK_LINK_OPERATION,
  DeleteTaskLinkResponse,
  LinkCandidatesInput,
  LinkCandidatesOutput,
  LinkId,
  LinkedTask,
  notFound,
  REMOVE_LINK_OPERATION,
  TASK_LINKS_MAX,
  TaskLinksOutput,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type LinkOtherKind,
  type TaskLink,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, links, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { CreateTaskLinkResult, DeleteTaskLinkResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  advanceCycleSearch,
  linkEnds,
  normalizeCreateTaskLinkInput,
  normalizeDeleteTaskLinkInput,
  normalizeLinkCandidatesInput,
  pairConflict,
  relationSeenFrom,
  startCycleSearch,
  type CycleSearch,
  type LinkEnds,
} from '../domain/task-links.ts';
import { linkActivityPayloads } from '../domain/task-doc-links.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { visibleTask } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope, tasksInReadScope } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const StoredKind = z.enum(['blocks', 'related']);
const LinkRow = z.object({ id: LinkId, kind: StoredKind, fromItemId: z.uuid(), toItemId: z.uuid() });
const EdgeRow = z.object({ from: z.uuid(), to: z.uuid() });
const CountRow = z.object({ total: z.int() });
const RefRow = z.object({ ref: z.string() });
const ActivityIdRow = z.object({ id: z.uuid() });

const LINKED_COLUMNS = {
  id: items.id,
  ref: items.ref,
  title: items.title,
  listId: tasks.listId,
  statusId: tasks.statusId,
  statusGroup: statuses.group,
};

export async function visibleLinkedTasks(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[]): Promise<Map<string, LinkedTask>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select(LINKED_COLUMNS)
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .where(and(visibleTask(workspaceId), inArray(items.id, [...ids])));
  return new Map(rows.map((row) => LinkedTask.parse(row)).map((task) => [task.id, task]));
}

function manualLinksOf(workspaceId: WorkspaceId, taskId: string) {
  return and(
    eq(links.workspaceId, workspaceId),
    eq(links.category, 'manual'),
    inArray(links.kind, ['blocks', 'related']),
    or(eq(links.fromItemId, taskId), eq(links.toItemId, taskId)),
    sql`exists (
      select 1 from items other_end
      where other_end.workspace_id = ${links.workspaceId}
        and other_end.id = case when ${links.fromItemId} = ${taskId}::uuid then ${links.toItemId} else ${links.fromItemId} end
        and other_end.type = 'task'
    )`,
  );
}

export async function listTaskLinks(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskLinksOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskLinksList, spanAttributes(ctx, FEATURES.links), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);
      const rows = (
        await tx
          .select({ id: links.id, kind: links.kind, fromItemId: links.fromItemId, toItemId: links.toItemId })
          .from(links)
          .where(manualLinksOf(ctx.workspaceId, task.id))
          .orderBy(asc(links.createdAt), asc(links.id))
          .limit(TASK_LINKS_MAX)
      ).map((row) => LinkRow.parse(row));
      const otherIds = rows.map((row) => (row.fromItemId === task.id ? row.toItemId : row.fromItemId));
      const others = await visibleLinkedTasks(tx, ctx.workspaceId, otherIds);
      const reachable = await tasksInReadScope(tx, ctx.workspaceId, scope, [...others.keys()]);
      const found: TaskLink[] = [];
      for (const row of rows) {
        const other = others.get(row.fromItemId === task.id ? row.toItemId : row.fromItemId);
        if (other !== undefined && (reachable === null || reachable.has(other.id))) found.push({ id: row.id, relation: relationSeenFrom(row.kind, row.fromItemId, task.id), task: other });
      }
      return TaskLinksOutput.parse({ taskId: task.id, items: found });
    });
  });
}

export async function listLinkCandidates(db: Database, context: ExecutionContextInput, idOrRef: string, input: LinkCandidatesInput): Promise<LinkCandidatesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskLinksCandidates, spanAttributes(ctx, FEATURES.links), async () => {
    const locator = parseTaskLocator(idOrRef);
    const query = normalizeLinkCandidatesInput(input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      const matches =
        query.term === null
          ? undefined
          : or(sql`strpos(lower(${items.title}), ${query.term}) > 0`, query.ref === null ? undefined : eq(items.ref, query.ref));
      const rows = await tx
        .select(LINKED_COLUMNS)
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .where(and(visibleTask(ctx.workspaceId), ne(items.id, task.id), matches))
        .orderBy(desc(items.updatedAt), asc(items.id))
        .limit(query.limit);
      return LinkCandidatesOutput.parse({ items: rows.map((row) => LinkedTask.parse(row)) });
    });
  });
}

function notExcluded(excluded: readonly string[]) {
  return excluded.length === 0 ? undefined : notInArray(links.id, [...excluded]);
}

async function countManualLinks(tx: Transaction, workspaceId: WorkspaceId, taskId: string, excluded: readonly string[], added: readonly LinkEnds[]): Promise<number> {
  const [row] = await tx
    .select({ total: sql<number>`(count(*))::int` })
    .from(links)
    .where(and(manualLinksOf(workspaceId, taskId), notExcluded(excluded)));
  return CountRow.parse(row).total + added.filter((ends) => ends.fromItemId === taskId || ends.toItemId === taskId).length;
}

async function manualLinksBetween(tx: Transaction, workspaceId: WorkspaceId, a: string, b: string, excluded: readonly string[], added: readonly LinkEnds[]): Promise<LinkEnds[]> {
  const rows = await tx
    .select({ id: links.id, kind: links.kind, fromItemId: links.fromItemId, toItemId: links.toItemId })
    .from(links)
    .where(
      and(
        eq(links.workspaceId, workspaceId),
        eq(links.category, 'manual'),
        inArray(links.kind, ['blocks', 'related']),
        or(and(eq(links.fromItemId, a), eq(links.toItemId, b)), and(eq(links.fromItemId, b), eq(links.toItemId, a))),
        notExcluded(excluded),
      ),
    );
  const pair = (ends: LinkEnds) => (ends.fromItemId === a && ends.toItemId === b) || (ends.fromItemId === b && ends.toItemId === a);
  return [...rows.map((row) => LinkRow.parse(row)).map(({ kind, fromItemId, toItemId }) => ({ kind, fromItemId, toItemId })), ...added.filter(pair)];
}

async function closesCycle(tx: Transaction, workspaceId: WorkspaceId, ends: LinkEnds, excluded: readonly string[], added: readonly LinkEnds[]): Promise<'cycle' | 'free' | 'limit'> {
  let search: CycleSearch = startCycleSearch(ends.toItemId);
  for (;;) {
    const rows = await tx
      .select({ from: links.fromItemId, to: links.toItemId })
      .from(links)
      .where(
        and(
          eq(links.workspaceId, workspaceId),
          eq(links.category, 'manual'),
          eq(links.kind, 'blocks'),
          inArray(links.fromItemId, [...search.frontier]),
          notExcluded(excluded),
        ),
      );
    const pending = added.filter((link) => link.kind === 'blocks' && search.frontier.includes(link.fromItemId)).map((link) => ({ from: link.fromItemId, to: link.toItemId }));
    const step = advanceCycleSearch(search, ends.fromItemId, [...rows.map((row) => EdgeRow.parse(row)), ...pending]);
    if (step.kind !== 'next') return step.kind;
    search = step.search;
  }
}

function issue(code: string, path: string = 'otherTaskId'): DomainFailure {
  return new DomainFailure(validation([{ path: [path], code }]));
}

export type LinkRefusal = 'links_limit' | 'already_linked' | 'opposite_link' | 'would_cycle';

export async function linkRefusal(tx: Transaction, workspaceId: WorkspaceId, ends: LinkEnds, excluded: readonly string[] = [], added: readonly LinkEnds[] = []): Promise<LinkRefusal | null> {
  if ((await countManualLinks(tx, workspaceId, ends.fromItemId, excluded, added)) >= TASK_LINKS_MAX) return 'links_limit';
  if ((await countManualLinks(tx, workspaceId, ends.toItemId, excluded, added)) >= TASK_LINKS_MAX) return 'links_limit';
  const conflict = pairConflict(ends, await manualLinksBetween(tx, workspaceId, ends.fromItemId, ends.toItemId, excluded, added));
  if (conflict !== null) return conflict;
  if (ends.kind === 'blocks') {
    const verdict = await closesCycle(tx, workspaceId, ends, excluded, added);
    if (verdict === 'cycle') return 'would_cycle';
    if (verdict === 'limit') return 'links_limit';
  }
  return null;
}

export async function insertManualLink(tx: Transaction, ctx: ExecutionContext, ends: LinkEnds): Promise<LinkId> {
  const [created] = await tx
    .insert(links)
    .values({ workspaceId: ctx.workspaceId, fromItemId: ends.fromItemId, toItemId: ends.toItemId, kind: ends.kind, category: 'manual', authorActorId: ctx.actorId })
    .returning({ id: links.id });
  return LinkId.parse(created?.id);
}

export async function lockManualLink(tx: Transaction, workspaceId: WorkspaceId, taskId: string, linkId: string): Promise<(LinkEnds & { readonly id: LinkId }) | undefined> {
  const [row] = await tx
    .select({ id: links.id, kind: links.kind, fromItemId: links.fromItemId, toItemId: links.toItemId })
    .from(links)
    .where(and(eq(links.id, linkId), manualLinksOf(workspaceId, taskId)))
    .for('update');
  return row === undefined ? undefined : LinkRow.parse(row);
}

export async function deleteManualLink(tx: Transaction, workspaceId: WorkspaceId, linkId: string): Promise<void> {
  await tx.delete(links).where(and(eq(links.workspaceId, workspaceId), eq(links.id, linkId)));
}

export function createTaskLinkOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: CreateTaskLinkInput,
  idempotencyKey: string,
): Promise<CreateTaskLinkResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskLinksAdd,
      operation: CREATE_TASK_LINK_OPERATION,
      normalize: () => normalizeCreateTaskLinkInput(taskId, input),
      responseSchema: CreateTaskLinkResponse,
      run: async (tx, ctx, request, traceId) => {
        await lockWorkspaceStructure(tx, ctx.workspaceId);
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
        const other = (await visibleLinkedTasks(tx, ctx.workspaceId, [request.otherTaskId])).get(request.otherTaskId);
        if (other === undefined) throw new DomainFailure(notFound('task'));

        const ends = linkEnds(request.relation, task.id, other.id);
        const refusal = await linkRefusal(tx, ctx.workspaceId, ends);
        if (refusal !== null) throw issue(refusal);

        const linkId = await insertManualLink(tx, ctx, ends);
        await writeLinkActivity(tx, ctx, traceId, ADD_LINK_OPERATION, { linkId, relation: request.relation, task, other });
        return CreateTaskLinkResponse.parse({ id: linkId, relation: request.relation, task: other });
      },
    },
    FEATURES.links,
  );
}

function inverse(relation: TaskLink['relation']): TaskLink['relation'] {
  if (relation === 'related') return 'related';
  return relation === 'blocks' ? 'blocked_by' : 'blocks';
}

export async function writeLinkActivity(
  tx: Transaction,
  ctx: ExecutionContext,
  traceId: string | null,
  operation: typeof ADD_LINK_OPERATION | typeof REMOVE_LINK_OPERATION,
  link: { linkId: string; relation: TaskLink['relation']; task: { id: string; ref: string }; other: { id: string; ref: string; kind?: LinkOtherKind } },
  origin: { readonly sessionId: string | null; readonly compensatedActivityId?: string } = { sessionId: null },
): Promise<string> {
  const base = { workspaceId: ctx.workspaceId, actorId: ctx.actorId, revision: null, traceId, sessionId: origin.sessionId, operation };
  const { own, theirs } = linkActivityPayloads({
    linkId: link.linkId,
    relation: link.relation,
    inverse: inverse(link.relation),
    taskRef: link.task.ref,
    otherRef: link.other.ref,
    ...(link.other.kind === undefined ? {} : { otherKind: link.other.kind }),
  });
  const adding = operation === ADD_LINK_OPERATION;
  const rows = await tx
    .insert(activity)
    .values([
      { ...base, itemId: link.task.id, before: adding ? null : own, after: adding ? own : null, compensatedActivityId: origin.compensatedActivityId ?? null },
      { ...base, itemId: link.other.id, before: adding ? null : theirs, after: adding ? theirs : null },
    ])
    .returning({ id: activity.id, itemId: activity.itemId });
  return ActivityIdRow.parse(rows.find((row) => row.itemId === link.task.id)).id;
}

export function deleteTaskLinkOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  linkId: string,
  idempotencyKey: string,
): Promise<DeleteTaskLinkResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskLinksRemove,
      operation: DELETE_TASK_LINK_OPERATION,
      normalize: () => normalizeDeleteTaskLinkInput(taskId, linkId),
      responseSchema: DeleteTaskLinkResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
        const found = await lockManualLink(tx, ctx.workspaceId, task.id, request.linkId);
        if (found === undefined) throw new DomainFailure(notFound('link'));
        const otherId = found.fromItemId === task.id ? found.toItemId : found.fromItemId;
        const [otherRow] = await tx
          .select({ ref: items.ref })
          .from(items)
          .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, otherId)));
        await deleteManualLink(tx, ctx.workspaceId, found.id);
        await writeLinkActivity(tx, ctx, traceId, REMOVE_LINK_OPERATION, {
          linkId: found.id,
          relation: relationSeenFrom(found.kind, found.fromItemId, task.id),
          task,
          other: { id: otherId, ref: RefRow.parse(otherRow).ref },
        });
        return DeleteTaskLinkResponse.parse({ id: found.id });
      },
    },
    FEATURES.links,
  );
}
