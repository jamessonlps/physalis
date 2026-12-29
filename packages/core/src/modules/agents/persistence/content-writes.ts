import {
  AgentSetTaskFieldsResponse,
  AgentSetTaskParentResponse,
  AgentSetTaskTagsResponse,
  AgentUpdateChecklistResponse,
  ChecklistId,
  ChecklistItemId,
  conflict,
  SET_TASK_FIELDS_OPERATION,
  TagId,
  validation,
  type AgentChecklistOpResult,
  type AgentSetTaskFieldsInput,
  type AgentSetTaskParentInput,
  type AgentSetTaskTagsInput,
  type AgentUpdateChecklistInput,
  type Checklist,
  type ExecutionContext,
  type ExecutionContextInput,
  type TaskOutput,
} from '@physalis/contracts';
import { activity, checklistItems, checklists, items, tags, type Database } from '@physalis/db';
import { SPAN_NAMES, type SpanName } from '@physalis/telemetry';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  nextTagIds,
  normalizeAgentSetTaskFieldsInput,
  normalizeAgentSetTaskParentInput,
  normalizeAgentSetTaskTagsInput,
  normalizeAgentUpdateChecklistInput,
  resolveChecklist,
  UPDATE_CHECKLIST_OPERATION,
  type NormalizedChecklistOp,
} from '../domain/agent-content.ts';
import { ADD_CHECKLIST_ITEM_OPERATION, CREATE_CHECKLIST_OPERATION, UPDATE_CHECKLIST_ITEM_OPERATION } from '../../task-content/index.ts';
import type { AgentContentResult } from '../domain/results.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import { positionAfter } from '../../../shared/domain/index.ts';
import type { CanonicalValue, WriteScopes } from '../../../shared/domain/index.ts';
import { SET_TASK_PARENT_OPERATION } from '../../tasks/index.ts';
import { SET_TASK_TAGS_OPERATION } from '../../task-content/index.ts';
import { locateList } from '../../hierarchy/index.ts';
import { assertTasksInScope, executeIdempotentWrite, rootOnly, type AgentGate, type TokenTargets } from '../../../shared/persistence/index.ts';
import type { AgentLock } from '../../../shared/persistence/index.ts';
import { bumpRevision } from '../../tasks/index.ts';
import { checklistActivity, readChecklistsWhere } from '../../task-content/index.ts';
import { resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { reparentTask } from '../../tasks/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { ensureTagIdsByName } from '../../task-content/index.ts';
import { applyTaskFields } from '../../task-content/index.ts';
import { applyTaskTags } from '../../task-content/index.ts';
import { fieldValuesFor, tagsFor } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { lockTask } from '../../tasks/index.ts';

const OPERATIONS = { tags: SET_TASK_TAGS_OPERATION, fields: SET_TASK_FIELDS_OPERATION, checklist: UPDATE_CHECKLIST_OPERATION, parent: SET_TASK_PARENT_OPERATION } as const;

export interface AgentWriteEnv {
  readonly traceId: string | null;
  readonly gate: AgentGate<NonNullable<AgentLock>>;
  readonly indexing: IndexingQueue | null;
}

export interface AgentContentWrite<Normalized extends CanonicalValue, Response> {
  readonly span: SpanName;
  readonly operation: string;
  readonly scopes: WriteScopes;
  readonly feature: (typeof FEATURES)[keyof typeof FEATURES];
  readonly normalize: () => Normalized;
  readonly tokenTargets: TokenTargets<Normalized>;
  readonly responseSchema: z.ZodType<Response>;
  readonly run: (tx: Transaction, ctx: ExecutionContext, request: Normalized, env: AgentWriteEnv) => Promise<Response>;
}

export async function agentContentWrite<Normalized extends CanonicalValue, Response>(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  now: Date,
  indexingSource: IndexingSource | null,
  write: AgentContentWrite<Normalized, Response>,
): Promise<AgentContentResult<Response>> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: write.scopes,
    now,
    tokenTargets: write.tokenTargets,
    span: write.span,
    feature: write.feature,
    operation: write.operation,
    normalize: write.normalize,
    hash: (request) => request,
    storedSchema: write.responseSchema,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, gate, prepared: indexing }) => {
      const response = await write.run(tx, ctx, request, { traceId, gate, indexing });
      return { stored: response, fresh: response };
    },
  });
}

export const TASK_IN_TOKEN_ROOT: TokenTargets<{ readonly taskId: string }> = (tx, ctx, request, scope) =>
  assertTasksInScope(tx, ctx.workspaceId, rootOnly(scope), [request.taskId]);

export function withReadTask<Request extends { readonly taskId: string }>(other: (request: Request) => string | null): TokenTargets<Request> {
  return async (tx, ctx, request, scope) => {
    await TASK_IN_TOKEN_ROOT(tx, ctx, request, scope);
    const otherId = other(request);
    if (otherId !== null) await assertTasksInScope(tx, ctx.workspaceId, scope, [otherId]);
  };
}

async function gateContentWrite(tx: Transaction, ctx: ExecutionContext, env: AgentWriteEnv, task: { readonly listId: string }): Promise<string | null> {
  const agent = await env.gate.authorize();
  return agent.charge(() => locateList(tx, ctx.workspaceId, task.listId));
}

async function lockForContent(tx: Transaction, ctx: ExecutionContext, taskId: string, expectedRevision: number): Promise<TaskOutput> {
  const task = await lockTask(tx, ctx.workspaceId, taskId);
  if (task.revision !== expectedRevision) throw new DomainFailure(conflict('revision'));
  return task;
}

async function settleRevision(tx: Transaction, task: TaskOutput, changed: boolean): Promise<number> {
  return changed ? bumpRevision(tx, task, {}) : task.revision;
}

const IdRow = z.object({ id: TagId });

async function existingTagIds(tx: Transaction, ctx: ExecutionContext, names: readonly string[]): Promise<TagId[]> {
  if (names.length === 0) return [];
  const rows = await tx
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.workspaceId, ctx.workspaceId), or(...names.map((name) => sql`lower(${tags.name}) = lower(${name})`))));
  return rows.map((row) => IdRow.parse(row).id);
}

export function agentSetTaskTagsOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentSetTaskTagsInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AgentContentResult<AgentSetTaskTagsResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, indexingSource, {
    span: SPAN_NAMES.taskTagsSet,
    operation: OPERATIONS.tags,
    scopes: SCOPE_OF_WRITE.add_tag,
    feature: FEATURES.tags,
    normalize: () => normalizeAgentSetTaskTagsInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentSetTaskTagsResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockForContent(tx, ctx, request.taskId, request.expectedRevision);
      const sessionId = await gateContentWrite(tx, ctx, env, task);
      const origin = { traceId: env.traceId, sessionId, revision: task.revision + 1 };
      const adding = (await ensureTagIdsByName(tx, ctx, request.add, origin)).map((id) => TagId.parse(id));
      const removing = new Set(await existingTagIds(tx, ctx, request.remove));
      const current = ((await tagsFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? []).map((tag) => tag.id);
      const applied = await applyTaskTags(tx, ctx, task, nextTagIds(current, adding, removing), origin);
      const revision = await settleRevision(tx, task, applied.changed);
      const finalTags = (await tagsFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? [];
      return AgentSetTaskTagsResponse.parse({ id: task.id, ref: task.ref, revision, tags: finalTags });
    },
  });
}

export function agentSetTaskFieldsOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentSetTaskFieldsInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AgentContentResult<AgentSetTaskFieldsResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, indexingSource, {
    span: SPAN_NAMES.taskFieldsSet,
    operation: OPERATIONS.fields,
    scopes: SCOPE_OF_WRITE.set_field_value,
    feature: FEATURES.fields,
    normalize: () => normalizeAgentSetTaskFieldsInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentSetTaskFieldsResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockForContent(tx, ctx, request.taskId, request.expectedRevision);
      const sessionId = await gateContentWrite(tx, ctx, env, task);
      const applied = await applyTaskFields(tx, ctx, task, request.changes, { traceId: env.traceId, sessionId, revision: task.revision + 1 }, 'values');
      const revision = await settleRevision(tx, task, applied.length > 0);
      const fields = (await fieldValuesFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? {};
      return AgentSetTaskFieldsResponse.parse({ id: task.id, ref: task.ref, revision, fields });
    },
  });
}

const PositionRow = z.object({ position: z.string() });

type ChecklistState = { id: ChecklistId; title: string; items: { id: ChecklistItemId; text: string; done: boolean }[] };

function findItem(state: readonly ChecklistState[], itemId: ChecklistItemId, index: number) {
  for (const checklist of state) {
    const item = checklist.items.find((candidate) => candidate.id === itemId);
    if (item !== undefined) return { checklist, item };
  }
  throw new DomainFailure(validation([{ path: ['ops', index, 'itemId'], code: 'unknown_checklist_item' }]));
}

function agentChecklistActivity(
  ctx: ExecutionContext,
  env: AgentWriteEnv,
  taskId: TaskOutput['id'],
  revision: number,
  sessionId: string | null,
  operation: string,
  shape: { readonly before: Readonly<Record<string, unknown>> | null; readonly after: Readonly<Record<string, unknown>> | null },
) {
  return { ...checklistActivity(ctx, env.traceId, taskId, operation, shape), revision, sessionId };
}

async function applyChecklistOp(
  tx: Transaction,
  ctx: ExecutionContext,
  env: AgentWriteEnv,
  task: TaskOutput,
  sessionId: string | null,
  state: ChecklistState[],
  op: NormalizedChecklistOp,
  index: number,
): Promise<AgentChecklistOpResult> {
  const revision = task.revision + 1;
  const record = (operation: string, before: Readonly<Record<string, unknown>> | null, after: Readonly<Record<string, unknown>>) =>
    tx.insert(activity).values(agentChecklistActivity(ctx, env, task.id, revision, sessionId, operation, { before, after }));
  if (op.op === 'create_checklist') {
    const [inserted] = await tx.insert(checklists).values({ workspaceId: ctx.workspaceId, itemId: task.id, title: op.name }).returning({ id: checklists.id });
    const checklistId = ChecklistId.parse(inserted?.id);
    state.push({ id: checklistId, title: op.name, items: [] });
    await record(CREATE_CHECKLIST_OPERATION, null, { checklistId, title: op.name });
    return { op: op.op, checklistId, itemId: null, changed: true };
  }
  if (op.op === 'add_item') {
    const target = resolveChecklist(state, op, index);
    if (!target.ok) throw new DomainFailure(validation([target.issue]));
    const { checklist } = target;
    const [last] = await tx
      .select({ position: checklistItems.position })
      .from(checklistItems)
      .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.checklistId, checklist.id)))
      .orderBy(desc(checklistItems.position), desc(checklistItems.id))
      .limit(1);
    const [inserted] = await tx
      .insert(checklistItems)
      .values({ workspaceId: ctx.workspaceId, checklistId: checklist.id, text: op.text, position: positionAfter(last === undefined ? null : PositionRow.parse(last).position) })
      .returning({ id: checklistItems.id });
    const itemId = ChecklistItemId.parse(inserted?.id);
    checklist.items.push({ id: itemId, text: op.text, done: false });
    await record(ADD_CHECKLIST_ITEM_OPERATION, null, { checklistId: checklist.id, title: checklist.title, text: op.text, itemId });
    return { op: op.op, checklistId: checklist.id, itemId, changed: true };
  }
  const { checklist, item } = findItem(state, op.itemId, index);
  const text = op.op === 'rename_item' ? op.text : item.text;
  const done = op.op === 'set_item_checked' ? op.checked : item.done;
  if (text === item.text && done === item.done) return { op: op.op, checklistId: checklist.id, itemId: item.id, changed: false };
  await tx
    .update(checklistItems)
    .set({ text, done })
    .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.id, item.id)));
  await record(
    UPDATE_CHECKLIST_ITEM_OPERATION,
    { checklistId: checklist.id, title: checklist.title, text: item.text, done: item.done, itemId: item.id },
    { checklistId: checklist.id, title: checklist.title, text, done, itemId: item.id },
  );
  item.text = text;
  item.done = done;
  return { op: op.op, checklistId: checklist.id, itemId: item.id, changed: true };
}

function toState(rows: readonly Checklist[]): ChecklistState[] {
  return rows.map((row) => ({ id: row.id, title: row.title, items: row.items.map((item) => ({ ...item })) }));
}

export function agentUpdateChecklistOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentUpdateChecklistInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AgentContentResult<AgentUpdateChecklistResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, indexingSource, {
    span: SPAN_NAMES.checklistItemUpdate,
    operation: OPERATIONS.checklist,
    scopes: SCOPE_OF_WRITE.update_checklist_item,
    feature: FEATURES.checklists,
    normalize: () => normalizeAgentUpdateChecklistInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentUpdateChecklistResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockForContent(tx, ctx, request.taskId, request.expectedRevision);
      const sessionId = await gateContentWrite(tx, ctx, env, task);
      const state = toState(await readChecklistsWhere(tx, ctx.workspaceId, eq(checklists.itemId, task.id)));
      const results: AgentChecklistOpResult[] = [];
      for (const [index, op] of request.ops.entries()) results.push(await applyChecklistOp(tx, ctx, env, task, sessionId, state, op, index));
      const revision = await settleRevision(tx, task, results.some((result) => result.changed));
      return AgentUpdateChecklistResponse.parse({ id: task.id, ref: task.ref, revision, results });
    },
  });
}

export function agentSetTaskParentOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentSetTaskParentInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AgentContentResult<AgentSetTaskParentResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, indexingSource, {
    span: SPAN_NAMES.taskSetParent,
    operation: OPERATIONS.parent,
    scopes: SCOPE_OF_WRITE.set_task_parent,
    feature: FEATURES.tasks,
    normalize: () => normalizeAgentSetTaskParentInput(taskId, input),
    tokenTargets: withReadTask((request) => request.parentTaskId),
    responseSchema: AgentSetTaskParentResponse,
    run: async (tx, ctx, request, env) => {
      const response = await reparentTask(tx, ctx, request, { traceId: env.traceId, archived: 'task_archived', authorize: (task) => gateContentWrite(tx, ctx, env, task) }, env.indexing);
      const [parent] =
        request.parentTaskId === null ? [] : await tx.select({ ref: items.ref }).from(items).where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, request.parentTaskId)));
      return AgentSetTaskParentResponse.parse({ ...response, parentRef: parent?.ref ?? null });
    },
  });
}
