import { CONNECTION_SCOPES, type AgentRootInput, type ConnectionScope, type ConnectionSummary, type CreateConnectionInput, type ExecutionContextInput } from '@physalis/contracts';
import { createCore, type Core } from '@physalis/core';
import { activity, actors, agentSessions, connections, idempotencyKeys, workspaceMembers, type Database } from '@physalis/db';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

const PERIOD_IDLE_MS = 30 * 60 * 1000;

export async function issueConnection(
  core: Core,
  ctx: ExecutionContextInput,
  input: CreateConnectionInput,
  now: Date = new Date(),
): Promise<{ token: string; connection: ConnectionSummary }> {
  const result = await core.createConnection(ctx, input, randomUUID(), now);
  if (result.replayed) throw new Error('A new key cannot be a replay.');
  return result.response;
}

export async function revokeToken(core: Core, ctx: ExecutionContextInput, connectionId: string, now: Date = new Date()): Promise<ConnectionSummary> {
  return (await core.revokeConnection(ctx, connectionId, randomUUID(), now)).response;
}

const periodDatabases = new Map<string, Database>();

export async function endSession(_core: Core, _ctx: ExecutionContextInput, sessionId: string, now: Date = new Date()): Promise<void> {
  const db = periodDatabases.get(sessionId);
  if (db === undefined) throw new Error('The period was not opened by grantAgentSession.');
  await db
    .update(agentSessions)
    .set({ endedAt: sql`greatest(${agentSessions.startedAt}, least(${now.toISOString()}::timestamptz, ${agentSessions.expiresAt}))` })
    .where(and(eq(agentSessions.id, sessionId), isNull(agentSessions.endedAt)));
}

export interface AgentGrantInput {
  readonly ctx: { readonly workspaceId: string; readonly actorId: string };
  readonly agentActorId: string;
  readonly scopes?: readonly ConnectionScope[];
  readonly root?: AgentRootInput;
  readonly places?: readonly AgentRootInput[];
  readonly now?: Date;
}

export interface AgentGrant {
  readonly ctx: { readonly workspaceId: string; readonly actorId: string; readonly tokenId: string };
  readonly token: string;
  readonly tokenId: string;
  readonly sessionId: string;
}

export async function grantAgentSession(db: Database, input: AgentGrantInput): Promise<AgentGrant> {
  const core = createCore(db);
  const now = input.now ?? new Date();
  const { workspaceId } = input.ctx;
  const { token, connection } = await issueConnection(
    core,
    input.ctx,
    {
      name: 'Test connection',
      scopes: [...(input.scopes ?? CONNECTION_SCOPES)],
      places: [...(input.places ?? [input.root ?? { kind: 'workspace' }])],
      expiresInDays: null,
    },
    now,
  );
  const sessionId = await db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(and(eq(connections.workspaceId, workspaceId), eq(connections.agentActorId, input.agentActorId)));
    if (held !== undefined) {
      const [spare] = await tx.insert(actors).values({ workspaceId, kind: 'agent', name: 'Previous agent' }).returning({ id: actors.id });
      await tx.update(connections).set({ agentActorId: spare?.id }).where(and(eq(connections.workspaceId, workspaceId), eq(connections.id, held.id)));
    }
    await tx
      .update(connections)
      .set({ agentActorId: input.agentActorId })
      .where(and(eq(connections.workspaceId, workspaceId), eq(connections.id, connection.id)));
    const [creator] = await tx
      .select({ userId: actors.userId })
      .from(actors)
      .where(and(eq(actors.workspaceId, workspaceId), eq(actors.id, input.ctx.actorId)));
    await tx
      .insert(agentSessions)
      .values({
        workspaceId,
        agentActorId: input.agentActorId,
        authorizedByUserId: String(creator?.userId),
        name: connection.name,
        startedAt: now,
        expiresAt: new Date(now.getTime() + PERIOD_IDLE_MS),
      })
      .onConflictDoNothing();
    const [open] = await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(and(eq(agentSessions.workspaceId, workspaceId), eq(agentSessions.agentActorId, input.agentActorId), isNull(agentSessions.endedAt)));
    return String(open?.id);
  });
  periodDatabases.set(sessionId, db);
  return { ctx: { workspaceId, actorId: input.agentActorId, tokenId: connection.id }, token, tokenId: connection.id, sessionId };
}

const WRITE_GROUPS = {
  create_space: ['create_space'],
  create_folder: ['create_folder'],
  create_list: ['create_list'],
  create_task: ['create_task'],
  update_task: [
    'update_task',
    'set_task_tags',
    'set_task_fields',
    'update_checklist',
    'set_task_parent',
    'link_tasks',
    'unlink_tasks',
    'link_doc',
    'unlink_doc',
    'set_task_recurrence',
    'add_reminder',
    'remove_reminder',
    'attach_file',
    'detach_file',
    'upload_attachment',
  ],
  add_comment: ['add_comment'],
  create_doc: ['create_doc'],
  append_to_doc: ['append_to_doc', 'edit_doc'],
  propose_plan: ['propose_plan'],
  rename: ['rename_space', 'rename_folder', 'rename_list', 'rename_doc'],
  archive_doc: ['archive_doc', 'restore_doc'],
  delete_doc: ['delete_doc', 'restore_doc_from_trash'],
  move_structure: ['move_folder', 'move_list', 'move_doc', 'reorder_space'],
} as const;

export type WriteGroup = keyof typeof WRITE_GROUPS;

export interface SessionUsage {
  readonly used: Readonly<Record<WriteGroup, number>>;
  readonly endedAt: Date | null;
  readonly expiresAt: Date;
}

export async function sessionUsage(db: Database, sessionId: string): Promise<SessionUsage> {
  const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
  if (row === undefined) throw new Error('Session not found.');
  const keys = await db
    .select({ operation: idempotencyKeys.operation, total: sql<number>`count(*)::int` })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.workspaceId, row.workspaceId),
        eq(idempotencyKeys.actorId, row.agentActorId),
        inArray(idempotencyKeys.operation, Object.values(WRITE_GROUPS).flat()),
      ),
    )
    .groupBy(idempotencyKeys.operation);
  const totalOf = (operations: readonly string[]) =>
    keys.filter((key) => operations.includes(key.operation)).reduce((sum, key) => sum + key.total, 0);
  const used: Record<WriteGroup, number> = {
    create_space: totalOf(WRITE_GROUPS.create_space),
    create_folder: totalOf(WRITE_GROUPS.create_folder),
    create_list: totalOf(WRITE_GROUPS.create_list),
    create_task: totalOf(WRITE_GROUPS.create_task),
    update_task: totalOf(WRITE_GROUPS.update_task),
    add_comment: totalOf(WRITE_GROUPS.add_comment),
    create_doc: totalOf(WRITE_GROUPS.create_doc),
    append_to_doc: totalOf(WRITE_GROUPS.append_to_doc),
    propose_plan: totalOf(WRITE_GROUPS.propose_plan),
    rename: totalOf(WRITE_GROUPS.rename),
    archive_doc: totalOf(WRITE_GROUPS.archive_doc),
    delete_doc: totalOf(WRITE_GROUPS.delete_doc),
    move_structure: totalOf(WRITE_GROUPS.move_structure),
  };
  return { used, endedAt: row.endedAt, expiresAt: row.expiresAt };
}

export async function activitySessions(db: Database, workspaceId: string): Promise<{ operation: string; sessionId: string | null }[]> {
  return db
    .select({ operation: activity.operation, sessionId: activity.sessionId })
    .from(activity)
    .where(eq(activity.workspaceId, workspaceId))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

export async function connectionRows(db: Database) {
  return db.select().from(connections).orderBy(asc(connections.createdAt), asc(connections.id));
}

export async function adminActivity(db: Database, workspaceId: string) {
  return db
    .select({
      actorId: activity.actorId,
      operation: activity.operation,
      itemId: activity.itemId,
      sessionId: activity.sessionId,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
    })
    .from(activity)
    .where(eq(activity.workspaceId, workspaceId))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

export async function removeWorkspaceMember(db: Database, workspaceId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  });
}

export async function sessionTaskActivity(
  db: Database,
  workspaceId: string,
  sessionId: string,
): Promise<{ id: string; itemId: string | null; operation: string; revision: number | null }[]> {
  return db
    .select({ id: activity.id, itemId: activity.itemId, operation: activity.operation, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.sessionId, sessionId), isNotNull(activity.itemId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

export async function lastSessionActivityId(db: Database, workspaceId: string, sessionId: string, itemId: string): Promise<string> {
  const last = (await sessionTaskActivity(db, workspaceId, sessionId)).filter((row) => row.itemId === itemId).at(-1);
  if (last === undefined) throw new Error('The session did not touch the task.');
  return last.id;
}

export async function undoActivity(db: Database, workspaceId: string) {
  return db
    .select({
      itemId: activity.itemId,
      actorId: activity.actorId,
      sessionId: activity.sessionId,
      compensatedActivityId: activity.compensatedActivityId,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.operation, 'undo_session')))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}
