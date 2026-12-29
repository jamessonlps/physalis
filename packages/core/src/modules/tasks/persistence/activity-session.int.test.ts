import type { ActivityEntry, TaskOutput } from '@physalis/contracts';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the history with session');
});

async function history(task: TaskOutput): Promise<ActivityEntry[]> {
  return (await core.listTaskActivity(fx.ctx, task.id, { limit: 100 })).items;
}

async function edit(ctx: { workspaceId: string; actorId: string }, task: TaskOutput, changes: { priority: 'high' | 'normal' | 'urgent' }) {
  const current = await core.getTask(fx.ctx, task.id);
  await core.updateTask(ctx, { taskId: task.id, expectedRevision: current.revision, changes }, randomUUID());
}

describe('[core:session-in-activity] session of each activity item', () => {
  it('[core:session-in-activity] the write by the agent brings the session (id and name) and the write by the person brings null, on the same task', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { response } = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Created by the agent' }, randomUUID());
    const task = await core.getTask(fx.ctx, response.id);
    await edit(fx.ctx, task, { priority: 'high' });
    await edit(grant.ctx, task, { priority: 'urgent' });

    const entries = await history(task);

    expect(entries.map((entry) => [entry.operation, entry.actor.kind, entry.session])).toEqual([
      ['create_task', 'agent', { id: grant.sessionId, name: 'Test connection' }],
      ['update_task', 'user', null],
      ['update_task', 'agent', { id: grant.sessionId, name: 'Test connection' }],
    ]);
  });

  it('[core:session-in-activity] each item carries the name of its own work period (the name of the connection when it opened), and the closed period keeps showing up', async () => {
    const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { response } = await core.createTask(first.ctx, { listId: fx.listId, title: 'In two sessions' }, randomUUID());
    const task = await core.getTask(fx.ctx, response.id);
    await endSession(core, fx.ctx, first.sessionId);
    await core.updateConnection(fx.ctx, first.tokenId, { name: 'Review of the afternoon' }, randomUUID(), new Date());
    await edit(first.ctx, task, { priority: 'normal' });

    const entries = await history(task);

    const second = entries[1]?.session?.id;
    expect(second).not.toBe(first.sessionId);
    expect(entries.map((entry) => entry.session)).toEqual([
      { id: first.sessionId, name: 'Test connection' },
      { id: second, name: 'Review of the afternoon' },
    ]);
  });

  it('[core:session-in-activity] the compensation of the undo belongs to the person: no session, even when restoring a change made by an agent', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Will be restored' }, randomUUID());
    const task = await core.getTask(fx.ctx, response.id);
    await edit(grant.ctx, task, { priority: 'urgent' });
    await endSession(core, fx.ctx, grant.sessionId);
    await core.undoAgentSession(fx.ctx, grant.sessionId, randomUUID());

    const entries = await history(task);

    expect(entries.map((entry) => [entry.operation, entry.actor.kind, entry.session?.id ?? null])).toEqual([
      ['create_task', 'user', null],
      ['update_task', 'agent', grant.sessionId],
      ['undo_session', 'user', null],
    ]);
  });

  it('[core:session-in-activity] the session comes in each page of the activity, with the cursor', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { response } = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Paginated' }, randomUUID());
    const task = await core.getTask(fx.ctx, response.id);
    await edit(fx.ctx, task, { priority: 'high' });
    await edit(grant.ctx, task, { priority: 'urgent' });

    const firstPage = await core.listTaskActivity(fx.ctx, task.id, { limit: 2 });
    const secondPage = await core.listTaskActivity(fx.ctx, task.id, { limit: 2, cursor: firstPage.nextCursor });

    expect(firstPage.items.map((entry) => entry.session?.name ?? null)).toEqual(['Test connection', null]);
    expect(secondPage.items.map((entry) => entry.session?.name ?? null)).toEqual(['Test connection']);
    expect(secondPage.nextCursor).toBeNull();
  });
});
