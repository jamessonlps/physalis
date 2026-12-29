import { activity, comments, connections, idempotencyKeys } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createSpace,
  createTaskViaCore,
  createWorkspace,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  taskState,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, count, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const BODY = 'I reviewed the contract and the penalty clause is missing.';

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for comments from the agent');
});

function grant(input: Partial<AgentGrantInput> = {}) {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
}

function comment(ctx: Parameters<Core['addAgentComment']>[0], taskId: string, body = BODY, key: string = randomUUID(), now?: Date) {
  return core.addAgentComment(ctx, taskId, { bodyMd: body }, key, now);
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function counts() {
  const [commentRows] = await testDb.db.select({ total: count() }).from(comments).where(eq(comments.workspaceId, fx.workspaceId));
  const [activityRows] = await testDb.db
    .select({ total: count() })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'add_comment')));
  const [keyRows] = await testDb.db
    .select({ total: count() })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'add_comment')));
  return { comments: commentRows?.total, activity: activityRows?.total, keys: keyRows?.total };
}

describe('[core:comment-agent-no-revision] the agent comment', () => {
  it('[core:comment-agent-no-revision] writes the agent author and the session, the activity with session and trace, does not touch the task and counts only as add_comment', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId });
    const { ctx, sessionId } = await grant();
    const before = await taskState(testDb.db, fx.workspaceId, task.id);

    const { response, replayed } = await comment({ ...ctx, traceId: TRACE }, task.id, `  ${BODY}`);

    expect(replayed).toBe(false);
    expect(response).toMatchObject({
      taskId: task.id,
      author: { id: fx.agentActorId, kind: 'agent' },
      session: { id: sessionId, name: 'Test connection' },
      bodyMd: `  ${BODY}`,
      editedAt: null,
    });
    const [row] = await testDb.db.select().from(comments).where(eq(comments.id, response.id));
    expect(row).toMatchObject({ authorActorId: fx.agentActorId, sessionId, itemId: task.id, deletedAt: null });
    const entries = await testDb.db
      .select({ operation: activity.operation, itemId: activity.itemId, actorId: activity.actorId, sessionId: activity.sessionId, traceId: activity.traceId, revision: activity.revision, before: activity.before, after: activity.after })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'add_comment')));
    expect(entries).toEqual([
      { operation: 'add_comment', itemId: task.id, actorId: fx.agentActorId, sessionId, traceId: TRACE, revision: null, before: null, after: { commentId: response.id } },
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, task.id)).toEqual(before);
    expect((await sessionUsage(testDb.db, sessionId)).used).toEqual({
      create_space: 0,
      create_folder: 0,
      create_list: 0,
      create_task: 0,
      update_task: 0,
      add_comment: 1,
      create_doc: 0,
      append_to_doc: 0,
      propose_plan: 0,
      rename: 0,
      archive_doc: 0,
      delete_doc: 0,
      move_structure: 0,
    });
    const listed = await core.listComments(fx.ctx, task.id, {});
    expect(listed.items).toEqual([response]);
  });

  it('[core:comment-agent-no-revision] the person\'s comment write still refuses the agent (forbidden, the route answers 403)', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId });
    const { ctx, sessionId } = await grant();
    const before = await counts();

    expect(await domainErrorOf(core.addComment(ctx, task.id, { bodyMd: BODY }, randomUUID()))).toEqual({ kind: 'forbidden' });

    expect(await counts()).toEqual(before);
    expect((await sessionUsage(testDb.db, sessionId)).used.add_comment).toBe(0);
  });
});

describe('[core:comment-agent-refusals] refusals of the agent comment', () => {
  it('[core:comment-agent-refusals] a revoked or expired connection, a connection without tasks:write and the person are forbidden; a task outside the places is not_found; nothing is written', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId });
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const { list: otherList } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id });
    const outside = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.id });
    const NOW = new Date('2026-11-15T12:00:00.000Z');
    const before = await counts();

    const revoked = await grant({ now: NOW });
    await testDb.db.update(connections).set({ revokedAt: NOW }).where(eq(connections.id, revoked.tokenId));
    expect(await domainErrorOf(comment(revoked.ctx, task.id, BODY, randomUUID(), NOW))).toEqual({ kind: 'forbidden' });
    const expiring = await grant({ now: NOW });
    await testDb.db.update(connections).set({ expiresAt: new Date(NOW.getTime() + 60_000) }).where(eq(connections.id, expiring.tokenId));
    expect(await domainErrorOf(comment(expiring.ctx, task.id, BODY, randomUUID(), new Date(NOW.getTime() + 60_000)))).toEqual({ kind: 'forbidden' });

    const readOnly = await grant({ scopes: ['docs:write'], now: NOW });
    expect(await domainErrorOf(comment(readOnly.ctx, task.id, BODY, randomUUID(), NOW))).toEqual({ kind: 'forbidden', scope: 'tasks:write' });
    const placed = await grant({ root: { kind: 'space', id: fx.spaceId }, now: NOW });
    expect(await domainErrorOf(comment(placed.ctx, outside.id, BODY, randomUUID(), NOW))).toEqual({ kind: 'not_found', resource: 'task' });

    expect(await domainErrorOf(comment(fx.ctx, task.id))).toEqual({ kind: 'forbidden' });

    expect(await counts()).toEqual(before);
  });

  it('[core:comment-agent-refusals] an archived task is validation task_archived; from another workspace or deleted, not_found; nothing is written', async () => {
    const archived = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId });
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    const deleted = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId });
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [deleted.id]);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { ...other.ctx, listId: other.listId });
    await createWorkspace(testDb.db, { name: 'Empty' });
    const { ctx, sessionId } = await grant();
    const before = await counts();

    expect(await domainErrorOf(comment(ctx, archived.id))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await domainErrorOf(comment(ctx, foreign.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(comment(ctx, deleted.id))).toEqual({ kind: 'not_found', resource: 'task' });

    expect(await counts()).toEqual(before);
    expect((await sessionUsage(testDb.db, sessionId)).used.add_comment).toBe(0);
  });
});

describe('[core:comment-agent-idempotent] agent comment, idempotent', () => {
  it('[core:comment-agent-idempotent] repeating the key returns the same comment with no new write; another request with the same key is conflict idempotency', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId });
    const { ctx, sessionId } = await grant();

    const first = await comment(ctx, task.id, BODY, 'comment-agent');
    const after = await counts();
    const again = await comment(ctx, task.id, BODY, 'comment-agent');

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await counts()).toEqual(after);
    expect((await sessionUsage(testDb.db, sessionId)).used.add_comment).toBe(1);
    expect(await domainErrorOf(comment(ctx, task.id, 'Another text', 'comment-agent'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect((await sessionUsage(testDb.db, sessionId)).used.add_comment).toBe(1);
  });
});
