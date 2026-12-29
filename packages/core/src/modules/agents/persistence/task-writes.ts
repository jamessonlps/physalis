import {
  ADD_LINK_OPERATION,
  AgentAddReminderResponse,
  AgentLinkDocResponse,
  AgentLinkTasksResponse,
  AgentRemoveReminderResponse,
  AgentSetTaskRecurrenceResponse,
  AgentUnlinkDocResponse,
  AgentUnlinkTasksResponse,
  notFound,
  REMOVE_LINK_OPERATION,
  validation,
  type AgentAddReminderInput,
  type AgentLinkDocInput,
  type AgentLinkTasksInput,
  type AgentRemoveReminderInput,
  type AgentSetTaskRecurrenceInput,
  type AgentUnlinkDocInput,
  type AgentUnlinkTasksInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type TaskOutput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, actors, folders, items, lists, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AGENT_ADD_REMINDER_OPERATION,
  AGENT_REMOVE_REMINDER_OPERATION,
  AGENT_SET_TASK_RECURRENCE_OPERATION,
  LINK_DOC_OPERATION,
  LINK_TASKS_OPERATION,
  normalizeAgentAddReminderInput,
  normalizeAgentLinkDocInput,
  normalizeAgentLinkTasksInput,
  normalizeAgentRemoveReminderInput,
  normalizeAgentSetTaskRecurrenceInput,
  normalizeAgentUnlinkDocInput,
  normalizeAgentUnlinkTasksInput,
  UNLINK_DOC_OPERATION,
  UNLINK_TASKS_OPERATION,
  type NormalizedAgentLinkDoc,
} from '../domain/agent-task-writes.ts';
import type { AgentContentResult } from '../domain/results.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import {
  deleteManualLink,
  insertManualLink,
  linkableDoc,
  linkEnds,
  linkRefusal,
  lockManualLink,
  relationSeenFrom,
  removeTaskDocLink,
  storeTaskDocLink,
  visibleLinkedTasks,
  writeLinkActivity,
} from '../../task-content/index.ts';
import { assertDocInReach, findDocId } from '../../docs/index.ts';
import { writeRecurrence } from '../../tasks/index.ts';
import {
  ADD_REMINDER_OPERATION,
  agentReminder,
  lockTaskReminder,
  markReminderRemoved,
  personReminderOwner,
  REMOVE_REMINDER_OPERATION,
  scheduleReminder,
  type ReminderOwner,
} from '../../reminders/index.ts';
import { locateList } from '../../hierarchy/index.ts';
import {
  agentDestinationAllows,
  chainFrom,
  FEATURES,
  findTask,
  lockItemLinks,
  lockWorkspaceStructure,
  type AgentDestinationScope,
  type TokenTargets,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import { agentContentWrite, TASK_IN_TOKEN_ROOT, withReadTask, type AgentWriteEnv } from './content-writes.ts';

const UserRow = z.object({ userId: z.uuid() });
const DocPlaceRow = z.object({ spaceId: z.uuid().nullable(), folderPath: z.array(z.uuid()).nullable(), listId: z.uuid().nullable() });

function issue(code: string, path: string): DomainFailure {
  return new DomainFailure(validation([{ path: [path], code }]));
}

async function lockedTask(tx: Transaction, ctx: ExecutionContext, taskId: string, lock?: 'no key update' | 'share'): Promise<TaskOutput> {
  const task = await findTask(tx, ctx.workspaceId, eq(items.id, taskId), lock);
  if (task === undefined) throw new DomainFailure(notFound('task'));
  if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
  return task;
}

export async function listInAgentReach(tx: Transaction, workspaceId: WorkspaceId, scope: AgentDestinationScope | null, listId: string): Promise<boolean> {
  if (scope === null) return true;
  const [row] = await tx
    .select({ spaceId: lists.spaceId, folderPath: folders.pathIds, listId: lists.id })
    .from(lists)
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, listId)));
  return row !== undefined && agentDestinationAllows(tx, scope, [chainFrom(row.spaceId, row.folderPath, row.listId)]);
}

export async function docInAgentReach(tx: Transaction, workspaceId: WorkspaceId, scope: AgentDestinationScope | null, docId: string): Promise<boolean> {
  if (scope === null) return true;
  const result = await tx.execute(sql`
    select coalesce(d.space_id, f.space_id, l.space_id) as "spaceId", coalesce(f.path_ids, lf.path_ids) as "folderPath", d.list_id as "listId"
    from docs d
    left join folders f on f.workspace_id = d.workspace_id and f.id = d.folder_id
    left join lists l on l.workspace_id = d.workspace_id and l.id = d.list_id
    left join folders lf on lf.workspace_id = l.workspace_id and lf.id = l.folder_id
    where d.workspace_id = ${workspaceId} and d.item_id = ${docId}`);
  const place = DocPlaceRow.parse(result.rows[0]);
  return agentDestinationAllows(tx, scope, [chainFrom(place.spaceId, place.folderPath, place.listId)]);
}

export async function reminderOwnerOf(tx: Transaction, ctx: ExecutionContext, scope: AgentDestinationScope | null): Promise<ReminderOwner> {
  if (scope === null) {
    const [row] = await tx
      .select({ userId: actors.userId })
      .from(actors)
      .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, ctx.actorId)));
    return personReminderOwner(tx, ctx.workspaceId, UserRow.parse(row).userId);
  }
  return personReminderOwner(tx, ctx.workspaceId, scope.grant.createdByUserId);
}

async function chargeOn(tx: Transaction, ctx: ExecutionContext, env: AgentWriteEnv, task: Pick<TaskOutput, 'listId'>) {
  const agent = await env.gate.authorize();
  const sessionId = await agent.charge(() => locateList(tx, ctx.workspaceId, task.listId));
  return { sessionId, scope: agent.write };
}

export function agentLinkTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentLinkTasksInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentLinkTasksResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.taskLinksAdd,
    operation: LINK_TASKS_OPERATION,
    scopes: SCOPE_OF_WRITE.add_link,
    feature: FEATURES.links,
    normalize: () => normalizeAgentLinkTasksInput(taskId, input),
    tokenTargets: withReadTask((request) => request.otherTaskId),
    responseSchema: AgentLinkTasksResponse,
    run: async (tx, ctx, request, env) => {
      await lockWorkspaceStructure(tx, ctx.workspaceId);
      const task = await lockedTask(tx, ctx, request.taskId);
      const other = (await visibleLinkedTasks(tx, ctx.workspaceId, [request.otherTaskId])).get(request.otherTaskId);
      if (other === undefined) throw new DomainFailure(notFound('task'));
      const agent = await env.gate.authorize();
      if (!(await listInAgentReach(tx, ctx.workspaceId, agent.write, other.listId))) throw new DomainFailure(notFound('task'));
      const sessionId = await agent.charge(() => locateList(tx, ctx.workspaceId, task.listId));
      const ends = linkEnds(request.relation, task.id, other.id);
      const refusal = await linkRefusal(tx, ctx.workspaceId, ends);
      if (refusal !== null) throw issue(refusal, 'otherTaskId');
      const linkId = await insertManualLink(tx, ctx, ends);
      await writeLinkActivity(tx, ctx, env.traceId, ADD_LINK_OPERATION, { linkId, relation: request.relation, task, other }, { sessionId });
      return AgentLinkTasksResponse.parse({ id: task.id, ref: task.ref, link: { id: linkId, relation: request.relation, task: other } });
    },
  });
}

export function agentUnlinkTasksOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentUnlinkTasksInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentUnlinkTasksResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.taskLinksRemove,
    operation: UNLINK_TASKS_OPERATION,
    scopes: SCOPE_OF_WRITE.remove_link,
    feature: FEATURES.links,
    normalize: () => normalizeAgentUnlinkTasksInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentUnlinkTasksResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockedTask(tx, ctx, request.taskId);
      const { sessionId, scope } = await chargeOn(tx, ctx, env, task);
      const found = await lockManualLink(tx, ctx.workspaceId, task.id, request.linkId);
      if (found === undefined) throw new DomainFailure(notFound('link'));
      const otherId = found.fromItemId === task.id ? found.toItemId : found.fromItemId;
      const other = (await visibleLinkedTasks(tx, ctx.workspaceId, [otherId])).get(otherId);
      if (other === undefined || !(await listInAgentReach(tx, ctx.workspaceId, scope, other.listId))) throw new DomainFailure(notFound('link'));
      await deleteManualLink(tx, ctx.workspaceId, found.id);
      await writeLinkActivity(tx, ctx, env.traceId, REMOVE_LINK_OPERATION, { linkId: found.id, relation: relationSeenFrom(found.kind, found.fromItemId, task.id), task, other }, { sessionId });
      return AgentUnlinkTasksResponse.parse({ id: task.id, ref: task.ref, linkId: found.id });
    },
  });
}

const LINK_DOC_TARGETS: TokenTargets<NormalizedAgentLinkDoc> = async (tx, ctx, request, scope) => {
  await TASK_IN_TOKEN_ROOT(tx, ctx, request, scope);
  await assertDocInReach(tx, ctx.workspaceId, scope, request.doc);
};

export function agentLinkDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentLinkDocInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentLinkDocResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.taskLinksAdd,
    operation: LINK_DOC_OPERATION,
    scopes: SCOPE_OF_WRITE.add_link,
    feature: FEATURES.links,
    normalize: () => normalizeAgentLinkDocInput(taskId, input),
    tokenTargets: LINK_DOC_TARGETS,
    responseSchema: AgentLinkDocResponse,
    run: async (tx, ctx, request, env) => {
      const docId = await findDocId(tx, ctx.workspaceId, request.doc);
      await lockItemLinks(tx, ctx.workspaceId, [request.taskId, docId]);
      const task = await lockedTask(tx, ctx, request.taskId);
      const doc = await linkableDoc(tx, ctx.workspaceId, docId);
      if (doc === undefined) throw new DomainFailure(notFound('doc'));
      const agent = await env.gate.authorize();
      const sessionId = await agent.charge(() => locateList(tx, ctx.workspaceId, task.listId));
      const { linkId } = await storeTaskDocLink(tx, ctx, env.traceId, task, doc, { sessionId });
      return AgentLinkDocResponse.parse({ id: task.id, ref: task.ref, link: { id: linkId, doc } });
    },
  });
}

export function agentUnlinkDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentUnlinkDocInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentUnlinkDocResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.taskLinksRemove,
    operation: UNLINK_DOC_OPERATION,
    scopes: SCOPE_OF_WRITE.remove_link,
    feature: FEATURES.links,
    normalize: () => normalizeAgentUnlinkDocInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentUnlinkDocResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockedTask(tx, ctx, request.taskId);
      const { sessionId, scope } = await chargeOn(tx, ctx, env, task);
      const removed = await removeTaskDocLink(tx, ctx, env.traceId, task, request.linkId, { sessionId }, (doc) => docInAgentReach(tx, ctx.workspaceId, scope, doc.id));
      return AgentUnlinkDocResponse.parse({ id: task.id, ref: task.ref, linkId: removed.linkId });
    },
  });
}

export function agentSetTaskRecurrenceOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentSetTaskRecurrenceInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentSetTaskRecurrenceResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.taskRecurrenceSet,
    operation: AGENT_SET_TASK_RECURRENCE_OPERATION,
    scopes: SCOPE_OF_WRITE.set_recurrence,
    feature: FEATURES.recurrence,
    normalize: () => normalizeAgentSetTaskRecurrenceInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentSetTaskRecurrenceResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockedTask(tx, ctx, request.taskId, 'no key update');
      const { sessionId } = await chargeOn(tx, ctx, env, task);
      await writeRecurrence(tx, ctx, task, request.recurrence, now, { traceId: env.traceId, sessionId });
      return AgentSetTaskRecurrenceResponse.parse({ id: task.id, ref: task.ref, recurrence: request.recurrence });
    },
  });
}

export function agentAddReminderOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentAddReminderInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentAddReminderResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.reminderCreate,
    operation: AGENT_ADD_REMINDER_OPERATION,
    scopes: SCOPE_OF_WRITE.add_reminder,
    feature: FEATURES.reminders,
    normalize: () => normalizeAgentAddReminderInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentAddReminderResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockedTask(tx, ctx, request.taskId, 'share');
      const { sessionId, scope } = await chargeOn(tx, ctx, env, task);
      const reminder = await scheduleReminder(tx, ctx, task, request.trigger, await reminderOwnerOf(tx, ctx, scope), now);
      await tx.insert(activity).values({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        operation: ADD_REMINDER_OPERATION,
        itemId: task.id,
        before: null,
        after: { ...request.trigger, reminderId: reminder.id },
        revision: null,
        traceId: env.traceId,
        sessionId,
      });
      return AgentAddReminderResponse.parse({ id: task.id, ref: task.ref, reminder: agentReminder(reminder) });
    },
  });
}

export function agentRemoveReminderOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: AgentRemoveReminderInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentRemoveReminderResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.reminderDelete,
    operation: AGENT_REMOVE_REMINDER_OPERATION,
    scopes: SCOPE_OF_WRITE.remove_reminder,
    feature: FEATURES.reminders,
    normalize: () => normalizeAgentRemoveReminderInput(taskId, input),
    tokenTargets: TASK_IN_TOKEN_ROOT,
    responseSchema: AgentRemoveReminderResponse,
    run: async (tx, ctx, request, env) => {
      const task = await lockedTask(tx, ctx, request.taskId);
      const { sessionId } = await chargeOn(tx, ctx, env, task);
      const reminder = await lockTaskReminder(tx, ctx.workspaceId, task.id, request.reminderId);
      if (reminder === undefined) throw new DomainFailure(notFound('reminder'));
      await markReminderRemoved(tx, ctx.workspaceId, reminder.id, now);
      await tx.insert(activity).values({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        operation: REMOVE_REMINDER_OPERATION,
        itemId: task.id,
        before: { ...reminder.trigger, reminderId: reminder.id },
        after: null,
        revision: null,
        traceId: env.traceId,
        sessionId,
      });
      return AgentRemoveReminderResponse.parse({ id: task.id, ref: task.ref, reminderId: reminder.id });
    },
  });
}
