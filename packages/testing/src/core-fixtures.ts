import { activity, authSessions, folders, idempotencyKeys, items, lists, refCounters, spaces, statuses, tasks, type Database } from '@physalis/db';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { createAgentActor, createList, createSpace, createUserActor, createWorkspace } from './factories.ts';

export interface CoreFixture {
  workspaceId: string;
  actorId: string;
  agentActorId: string;
  spaceId: string;
  listId: string;
  statusIds: { notStarted: string; active: string; closed: string };
  ctx: { workspaceId: string; actorId: string };
}

export async function createCoreFixture(db: Database, name = 'Workspace of the core'): Promise<CoreFixture> {
  const workspace = await createWorkspace(db, { name });
  const { actor } = await createUserActor(db, { workspaceId: workspace.id });
  const agent = await createAgentActor(db, { workspaceId: workspace.id });
  const space = await createSpace(db, { workspaceId: workspace.id });
  const { list, notStarted, active, closed } = await createList(db, { workspaceId: workspace.id, spaceId: space.id });
  return {
    workspaceId: workspace.id,
    actorId: actor.id,
    agentActorId: agent.id,
    spaceId: space.id,
    listId: list.id,
    statusIds: { notStarted: notStarted.id, active: active.id, closed: closed.id },
    ctx: { workspaceId: workspace.id, actorId: actor.id },
  };
}

export interface WorkspaceSnapshot {
  items: number;
  tasks: number;
  activity: number;
  idempotencyKeys: number;
  nextTaskNumber: number | null;
}

export async function workspaceSnapshot(db: Database, workspaceId: string): Promise<WorkspaceSnapshot> {
  const countOf = async (table: typeof items | typeof tasks | typeof activity | typeof idempotencyKeys) => {
    const [row] = await db.select({ total: count() }).from(table).where(eq(table.workspaceId, workspaceId));
    return row?.total ?? 0;
  };
  const [counter] = await db
    .select({ next: refCounters.nextNumber })
    .from(refCounters)
    .where(eq(refCounters.workspaceId, workspaceId));
  return {
    items: await countOf(items),
    tasks: await countOf(tasks),
    activity: await countOf(activity),
    idempotencyKeys: await countOf(idempotencyKeys),
    nextTaskNumber: counter?.next ?? null,
  };
}

export async function waitingSessions(pool: Pool, waitEvent: 'advisory' | 'transactionid' | 'tuple'): Promise<number> {
  const result = await pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = $1`,
    [waitEvent],
  );
  return result.rows[0]?.total ?? 0;
}

export interface AuthSessionRow {
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export async function authSessionRows(db: Database): Promise<AuthSessionRow[]> {
  return db
    .select({ tokenHash: authSessions.tokenHash, expiresAt: authSessions.expiresAt, revokedAt: authSessions.revokedAt })
    .from(authSessions)
    .orderBy(asc(authSessions.createdAt), asc(authSessions.id));
}

export async function activityTraceIds(db: Database, workspaceId: string): Promise<(string | null)[]> {
  const rows = await db
    .select({ traceId: activity.traceId })
    .from(activity)
    .where(eq(activity.workspaceId, workspaceId))
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.map((row) => row.traceId);
}

export interface TaskState {
  title: string;
  revision: number;
  updatedAt: Date;
  archivedAt: Date | null;
  descriptionMd: string;
  statusId: string;
  taskType: string;
  priority: string | null;
  startDate: string | null;
  dueDate: string | null;
  assigneeActorId: string | null;
  estimateMinutes: number | null;
  listId: string;
  parentTaskId: string | null;
  position: string;
  tsv: string;
}

export async function taskState(db: Database, workspaceId: string, taskId: string): Promise<TaskState> {
  const [row] = await db
    .select({
      title: items.title,
      revision: items.revision,
      updatedAt: items.updatedAt,
      archivedAt: items.archivedAt,
      descriptionMd: tasks.descriptionMd,
      statusId: tasks.statusId,
      taskType: tasks.taskType,
      priority: tasks.priority,
      startDate: tasks.startDate,
      dueDate: tasks.dueDate,
      assigneeActorId: tasks.assigneeActorId,
      estimateMinutes: tasks.estimateMinutes,
      listId: tasks.listId,
      parentTaskId: tasks.parentTaskId,
      position: tasks.position,
      tsv: sql<string>`${tasks.tsv}::text`,
    })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.id, taskId)));
  if (row === undefined) throw new Error('Task not found in the workspace.');
  return row;
}

export interface ActivityEntry {
  actorId: string;
  operation: string;
  before: unknown;
  after: unknown;
  revision: number | null;
  traceId: string | null;
}

export async function activityOf(db: Database, workspaceId: string, itemId: string): Promise<ActivityEntry[]> {
  return db
    .select({
      actorId: activity.actorId,
      operation: activity.operation,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.itemId, itemId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

export interface IdempotencyEntry {
  actorId: string;
  operation: string;
  key: string;
  response: unknown;
}

export async function idempotencyEntries(db: Database, workspaceId: string): Promise<IdempotencyEntry[]> {
  return db
    .select({
      actorId: idempotencyKeys.actorId,
      operation: idempotencyKeys.operation,
      key: idempotencyKeys.key,
      response: idempotencyKeys.response,
    })
    .from(idempotencyKeys)
    .where(eq(idempotencyKeys.workspaceId, workspaceId))
    .orderBy(asc(idempotencyKeys.actorId), asc(idempotencyKeys.operation), asc(idempotencyKeys.key));
}

export interface StructureSnapshot {
  spaces: number;
  folders: number;
  lists: number;
  statuses: number;
  activity: number;
  idempotencyKeys: number;
}

export async function structureSnapshot(db: Database, workspaceId: string): Promise<StructureSnapshot> {
  const countOf = async (table: typeof spaces | typeof folders | typeof lists | typeof statuses | typeof activity | typeof idempotencyKeys) => {
    const [row] = await db.select({ total: count() }).from(table).where(eq(table.workspaceId, workspaceId));
    return row?.total ?? 0;
  };
  return {
    spaces: await countOf(spaces),
    folders: await countOf(folders),
    lists: await countOf(lists),
    statuses: await countOf(statuses),
    activity: await countOf(activity),
    idempotencyKeys: await countOf(idempotencyKeys),
  };
}

export async function structureActivity(db: Database, workspaceId: string): Promise<ActivityEntry[]> {
  return db
    .select({
      actorId: activity.actorId,
      operation: activity.operation,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), inArray(activity.operation, ['create_space', 'create_folder', 'create_list'])))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

export async function listStatuses(db: Database, workspaceId: string, listId: string) {
  return db
    .select({
      name: statuses.name,
      group: statuses.group,
      color: statuses.color,
      position: statuses.position,
      isDefault: statuses.isDefault,
    })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), eq(statuses.listId, listId)))
    .orderBy(asc(statuses.position));
}
