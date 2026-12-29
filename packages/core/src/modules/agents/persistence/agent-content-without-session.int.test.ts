import { activity, checklists, connections, tags } from '@physalis/db';
import {
  createCoreFixture,
  createTaskViaCore,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  taskState,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for content without session');
});

type Ctx = { workspaceId: string; actorId: string; tokenId?: string };

const newTask = () => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task' });

function writes(ctx: Ctx, taskId: string, now?: Date, expectedRevision = 1) {
  return {
    set_task_tags: () => core.agentSetTaskTags(ctx, taskId, { expectedRevision, add: ['new'] }, randomUUID(), now),
    set_task_fields: () => core.agentSetTaskFields(ctx, taskId, { expectedRevision, values: [{ fieldId: randomUUID(), value: 'x' }] }, randomUUID(), now),
    update_checklist: () => core.agentUpdateChecklist(ctx, taskId, { expectedRevision, ops: [{ op: 'create_checklist', name: 'Plan' }] }, randomUUID(), now),
    set_task_parent: () => core.agentSetTaskParent(ctx, taskId, { expectedRevision, parentTaskId: null }, randomUUID(), now),
  };
}

async function footprint(taskId: string) {
  const operations = ['create_tag', 'add_tag', 'set_field_value', 'create_checklist', 'set_task_parent'];
  const rows = await testDb.db.select({ operation: activity.operation }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
  return {
    tags: (await testDb.db.select({ id: tags.id }).from(tags).where(eq(tags.workspaceId, fx.workspaceId))).length,
    checklists: (await testDb.db.select({ id: checklists.id }).from(checklists).where(eq(checklists.workspaceId, fx.workspaceId))).length,
    activities: rows.filter((row) => operations.includes(row.operation)).length,
    keys: (
      await testDb.pool.query<{ total: string }>(
        `SELECT count(*) AS total FROM idempotency_keys WHERE workspace_id = $1 AND operation IN ('set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent')`,
        [fx.workspaceId],
      )
    ).rows[0]?.total,
    revision: (await taskState(testDb.db, fx.workspaceId, taskId)).revision,
  };
}

async function expectAllForbidden(ctx: Ctx, taskId: string, now?: Date, expectedRevision = 1, expected: object = { kind: 'forbidden' }) {
  const before = await footprint(taskId);
  for (const write of Object.values(writes(ctx, taskId, now, expectedRevision))) expect(await domainErrorOf(write())).toEqual(expected);
  expect(await footprint(taskId)).toEqual(before);
}

describe('[core:agent-content-no-session] a valid connection with tasks:write is required, and no session', () => {
  it('[core:agent-content-no-session] with the connection revoked: forbidden on all four, writing nothing', async () => {
    const target = await newTask();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await testDb.db.update(connections).set({ revokedAt: new Date() }).where(eq(connections.id, grant.tokenId));

    await expectAllForbidden(grant.ctx, target.id);
  });

  it('[core:agent-content-no-session] with the period closed by an undo or by the idle time: the next write opens another period and writes', async () => {
    const target = await newTask();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['before'] }, randomUUID());
    await endSession(core, fx.ctx, grant.sessionId);

    await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 2, add: ['after'] }, randomUUID());

    const sessions = await testDb.db.select({ sessionId: activity.sessionId }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, target.id), eq(activity.operation, 'add_tag')));
    expect(new Set(sessions.map((row) => row.sessionId)).size).toBe(2);
    expect((await sessionUsage(testDb.db, grant.sessionId)).endedAt).not.toBeNull();
  });

  it('[core:agent-content-no-session] with the connection expired on the clock of the call: forbidden on all four', async () => {
    const target = await newTask();
    const now = new Date();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    await testDb.db.update(connections).set({ expiresAt: new Date(now.getTime() + 60 * 60 * 1000) }).where(eq(connections.id, grant.tokenId));

    await expectAllForbidden(grant.ctx, target.id, new Date(now.getTime() + 2 * 60 * 60 * 1000));
  });

  it('[core:agent-content-no-session] with no connection in the context: forbidden; with a connection without tasks:write: forbidden naming the scope', async () => {
    const target = await newTask();
    await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await expectAllForbidden({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, target.id);

    const withoutScope = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, scopes: ['docs:write', 'attachments:write'] });
    await expectAllForbidden(withoutScope.ctx, target.id, undefined, 1, { kind: 'forbidden', scope: 'tasks:write' });
  });

  it('[core:agent-content-no-session] the person does not use the agent writes: forbidden on all four, before reserving the key', async () => {
    const target = await newTask();
    await expectAllForbidden(fx.ctx, target.id);
    const [row] = await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'set_task_tags'))).limit(1);
    expect(row).toBeUndefined();
  });
});
