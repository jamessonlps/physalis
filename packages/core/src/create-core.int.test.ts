import { UserId, WorkspaceId } from '@physalis/contracts';
import { createCoreFixture, createUserActor, createWorkspace, openTestDb, TEST_USER_PASSWORD, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCore, openCore } from './create-core.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  fx = await createCoreFixture(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[core:port] the core that the API uses', () => {
  it('[core:port] createTask says whether the response came from an idempotent replay', async () => {
    const core = createCore(testDb.db);
    const input = { listId: fx.listId, title: 'Repeated' };

    const first = await core.createTask(fx.ctx, input, 'door-1');
    const second = await core.createTask(fx.ctx, input, 'door-1');

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.response).toEqual(first.response);
  });

  it('[core:port] creates, reads by ref and finds the same task in search', async () => {
    const core = createCore(testDb.db);

    const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Plan the trip' }, 'door-2');
    const read = await core.getTask(fx.ctx, response.ref);
    const found = await core.searchTasks(fx.ctx, { q: 'trip' });

    expect(read).toMatchObject({ id: response.id, title: 'Plan the trip' });
    expect(found.items.map((hit) => hit.id)).toEqual([response.id]);
  });

  it('[core:port] the screen reads go through the port: hierarchy, list, subtasks, activity and "My work"', async () => {
    const core = createCore(testDb.db);
    const parent = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Parent of the port', dueDate: '2026-11-01' }, 'port-readings-1');
    const child = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Child of the port', parentTaskId: parent.response.id }, 'port-readings-2');

    const hierarchy = await core.getHierarchy(fx.ctx);
    const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { q: 'port' } });
    const subtasks = await core.listSubtasks(fx.ctx, parent.response.id);
    const history = await core.listTaskActivity(fx.ctx, child.response.id, {});
    const work = await core.getMyWork(fx.ctx, '2026-11-10', '2026-11-08');

    expect(hierarchy.spaces[0]?.lists.find((list) => list.id === fx.listId)?.openCount).toBeGreaterThanOrEqual(1);
    expect(page.items.map((item) => item.id)).toContain(parent.response.id);
    expect(subtasks.items.map((item) => item.id)).toEqual([child.response.id]);
    expect(history.items.map((entry) => entry.operation)).toEqual(['create_task']);
    expect(work.overdue.items.map((item) => item.id)).toContain(parent.response.id);
  });

  it('[core:port] setPassword, listWorkspaces and resolveActor work through the port, on the same database', async () => {
    const core = createCore(testDb.db);
    const now = new Date();
    const workspace = await createWorkspace(testDb.db, { name: 'Port workspace' });
    const { user, actor } = await createUserActor(testDb.db, { workspaceId: workspace.id });

    expect(await core.setPassword(user.email, 'the-new-password-of-the-port', now)).toEqual({ sessions: 0, mcpTokens: 0, agentSessions: 0 });
    const login = await core.login({ email: user.email, password: 'the-new-password-of-the-port' }, now);

    expect(login?.me.workspaces).toEqual([{ id: workspace.id, name: 'Port workspace', role: 'owner', actor: { id: actor.id, name: 'Test person' } }]);
    expect(await core.listWorkspaces(UserId.parse(user.id))).toEqual(login?.me.workspaces);
    expect(await core.resolveActor(UserId.parse(user.id), WorkspaceId.parse(workspace.id))).toBe(actor.id);
  });

  it('[core:port] openCore opens its own connection, authenticates and closes the pool (also twice)', async () => {
    const opened = openCore(testDb.connectionString, { max: 2 });
    try {
      const result = await opened.core.login({ email: 'dev@physalis.local', password: TEST_USER_PASSWORD }, new Date());

      expect(result?.me.user.email).toBe('dev@physalis.local');
      expect(await opened.core.authenticate(result?.session.token ?? '', new Date())).toMatchObject({
        email: 'dev@physalis.local',
      });
    } finally {
      await opened.close();
    }
    await expect(opened.close()).resolves.toBeUndefined();
    await expect(opened.core.authenticate('A'.repeat(43), new Date())).rejects.toThrow();
  });
});
