import {
  DeleteTaskResponse,
  ErrorResponse,
  GetContextToolOutput,
  ListTasksToolOutput,
  ListTrashOutput,
  PurgeTrashedTaskResponse,
  RestoreFromTrashResponse,
  SearchToolOutput,
  TaskOutput,
} from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  buildWorld,
  createCoreFixture,
  createLink,
  createList,
  createTaskViaCore,
  newAgentGrant,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
  type World,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type RunningApi } from '../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let api: ContractClient;
let contract: ReturnType<typeof createContractApp>;
let running: RunningApi;
let aurora: SeededWorkspace;
let stranger: CoreFixture;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  contract = createContractApp(core, clock);
  const bearer = await loginOverHttp(contract, 'dev@physalis.local', TEST_USER_PASSWORD);
  api = createClient(contract, bearer);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
  running = await startApi(core, clock);
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await running.close();
  await testDb.dispose();
});

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
let count = 0;
const nextKey = () => `trash-${String((count += 1))}`;

async function freshList(name: string) {
  const { list } = await createList(testDb.db, { workspaceId: aurora.id, spaceId: aurora.spaceIds[0], name });
  return list.id;
}

async function createTask(listId: string, title: string, parentTaskId?: string): Promise<TaskOutput> {
  const response = await api.post(`${base(aurora.id)}/tasks`, nextKey(), { listId, title, ...(parentTaskId === undefined ? {} : { parentTaskId }) });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

const deleteTask = (workspaceId: string, taskId: string, revision: number, key = nextKey()) => api.delete(`${base(workspaceId)}/tasks/${taskId}?expectedRevision=${String(revision)}`, key);
const restore = (workspaceId: string, taskId: string, key = nextKey()) => api.post(`${base(workspaceId)}/tasks/${taskId}/restore-from-trash`, key, undefined);
const purge = (workspaceId: string, taskId: string, key = nextKey()) => api.delete(`${base(workspaceId)}/trash/${taskId}`, key);
const trashPage = async (query = '') => {
  const response = await api.get(`${base(aurora.id)}/trash${query}`);
  expect(response.status).toBe(200);
  return ListTrashOutput.parse(await response.json());
};

async function errorBody(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:trash-routes-real] deleting, viewing the trash, restoring and permanently deleting over HTTP with the real core', () => {
  it('[api:trash-routes-real] deleting returns 200 and the repeat returns the same response; the task disappears from reads and shows in the trash; restoring brings it back; permanently deleting erases it', async () => {
    const listId = await freshList('List from Trash');
    const mother = await createTask(listId, 'Parent');
    const child = await createTask(listId, 'Child', mother.id);

    const deleted = await deleteTask(aurora.id, mother.id, 1, 'delete-http');
    const replay = await deleteTask(aurora.id, mother.id, 1, 'delete-http');

    expect(deleted.status).toBe(200);
    expect(deleted.headers.get('Idempotency-Replayed')).toBeNull();
    const response = DeleteTaskResponse.parse(await deleted.json());
    expect(response.deleted.map((item) => [item.id, item.revision]).sort()).toEqual([[mother.id, 2], [child.id, 2]].sort());
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(DeleteTaskResponse.parse(await replay.json())).toEqual(response);
    expect((await api.get(`${base(aurora.id)}/tasks/${mother.id}`)).status).toBe(404);
    const page = await trashPage();
    const entry = page.items.find((item) => (item.kind === 'task' ? item.task.id : item.doc.id) === mother.id);
    expect(entry).toMatchObject({ subtaskCount: 1, daysLeft: 30, origin: { listId, available: true } });
    expect(page.items.map((item) => (item.kind === 'task' ? item.task.id : item.doc.id))).not.toContain(child.id);

    const restored = await restore(aurora.id, mother.id, 'restore-http');
    const restoreReplay = await restore(aurora.id, mother.id, 'restore-http');
    expect(restored.status).toBe(200);
    expect(RestoreFromTrashResponse.parse(await restored.json()).restored.map((item) => [item.id, item.revision]).sort()).toEqual([[mother.id, 3], [child.id, 3]].sort());
    expect(restoreReplay.headers.get('Idempotency-Replayed')).toBe('true');
    expect((await api.get(`${base(aurora.id)}/tasks/${mother.id}`)).status).toBe(200);

    expect((await deleteTask(aurora.id, mother.id, 3)).status).toBe(200);
    const purged = await purge(aurora.id, mother.id, 'purge-http');
    expect(purged.status).toBe(200);
    expect(PurgeTrashedTaskResponse.parse(await purged.json()).purged.map((item) => item.id).sort()).toEqual([mother.id, child.id].sort());
    expect((await purge(aurora.id, mother.id)).status).toBe(404);
    expect((await trashPage()).items.map((item) => (item.kind === 'task' ? item.task.id : item.doc.id))).not.toContain(mother.id);
  });

  it('[api:trash-routes-real] the errors: an old revision returns 409 revision; outside the trash returns 422 not_in_trash; an archived list returns 422 list_gone; a subtask under a parent in the trash returns parent_in_trash; a ref in place of the id returns 422', async () => {
    const listId = await freshList('List of errors');
    const live = await createTask(listId, 'Active one');
    const mother = await createTask(listId, 'Parent');
    const child = await createTask(listId, 'Child', mother.id);

    const stale = await deleteTask(aurora.id, live.id, 7);
    expect(stale.status).toBe(409);
    expect(await errorBody(stale)).toMatchObject({ code: 'conflict', details: { reason: 'revision' } });
    for (const response of [await restore(aurora.id, live.id), await purge(aurora.id, live.id)]) {
      expect(response.status).toBe(422);
      expect((await errorBody(response)).details?.issues).toEqual([{ path: ['taskId'], code: 'not_in_trash' }]);
    }
    expect((await deleteTask(aurora.id, mother.id, 1)).status).toBe(200);
    const parentRefused = await restore(aurora.id, child.id);
    expect((await errorBody(parentRefused)).details?.issues).toEqual([{ path: ['taskId'], code: 'parent_in_trash' }]);
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [listId]);
    const gone = await restore(aurora.id, mother.id);
    expect(gone.status).toBe(422);
    expect((await errorBody(gone)).details?.issues).toEqual([{ path: ['taskId'], code: 'list_gone' }]);
    expect((await trashPage()).items.find((item) => (item.kind === 'task' ? item.task.id : item.doc.id) === mother.id)?.origin.available).toBe(false);
    expect((await deleteTask(aurora.id, live.ref, 1)).status).toBe(422);
  });
});

describe('[api:trash-isolation] the trash belongs only to the person and only to their workspace', () => {
  it('[api:trash-isolation] another person’s workspace and task return 404 without writing, and their trash does not show the tasks from here', async () => {
    const listId = await freshList('List of isolation');
    const task = await createTask(listId, 'Only mine');
    const theirs = await createTaskViaCore(testDb.db, { ...stranger.ctx, listId: stranger.listId, title: 'From the other workspace' });

    const crossed = [
      await deleteTask(stranger.workspaceId, task.id, 1),
      await restore(stranger.workspaceId, task.id),
      await purge(stranger.workspaceId, task.id),
      await api.get(`${base(stranger.workspaceId)}/trash`),
      await deleteTask(aurora.id, theirs.id, 1),
    ];

    expect(crossed.map((response) => response.status)).toEqual([404, 404, 404, 404, 404]);
    expect((await errorBody(crossed[0] ?? new Response())).details).toEqual({ resource: 'workspace' });
    expect((await errorBody(crossed[4] ?? new Response())).details).toEqual({ resource: 'task' });
    expect((await api.get(`${base(aurora.id)}/tasks/${task.id}`)).status).toBe(200);
    expect(await testDb.pool.query('SELECT 1 FROM items WHERE id = $1 AND deleted_at IS NOT NULL', [theirs.id])).toMatchObject({ rowCount: 0 });
  });

  it('[api:trash-isolation] the MCP token gets 401 on the four routes, and the task stays as it was (the agent gets 403 from the core)', async () => {
    const task = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Do token' });
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const headers = { Authorization: `Bearer ${grant.token}`, 'Idempotency-Key': nextKey() };
    const workspace = base(world.fx.workspaceId);

    const responses = await Promise.all([
      contract.request(`${workspace}/tasks/${task.id}?expectedRevision=1`, { method: 'DELETE', headers }),
      contract.request(`${workspace}/tasks/${task.id}/restore-from-trash`, { method: 'POST', headers }),
      contract.request(`${workspace}/trash/${task.id}`, { method: 'DELETE', headers }),
      contract.request(`${workspace}/trash`, { headers }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([401, 401, 401, 401]);
    expect((await createCore(testDb.db).getTask(world.fx.ctx, task.id)).revision).toBe(1);
    await expect(createCore(testDb.db).deleteTask(grant.ctx, task.id, { expectedRevision: 1 }, nextKey())).rejects.toMatchObject({ error: { kind: 'forbidden' } });
  });
});

describe('[api:trash-isolation] MCP does not see the deleted task', () => {
  it('[api:trash-isolation] get_item, list_tasks, search and get_context do not show the deleted task or subtask; the restored one comes back', async () => {
    const core = createCore(testDb.db);
    const top = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Skunk deleted by the world' });
    const sub = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Subtask of skunk', parentTaskId: top.id });
    const neighbour = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Neighbor of skunk' });
    await createLink(testDb.db, { workspaceId: world.fx.workspaceId, fromItemId: top.id, toItemId: neighbour.id, kind: 'related', authorActorId: world.fx.actorId });
    await core.deleteTask(world.fx.ctx, top.id, { expectedRevision: 1 }, nextKey());
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(running.mcpUrl, grant.token);
    try {
      expect(errorOf(await mcp.call('get_item', { ref: top.ref }))).toMatchObject({ code: 'not_found' });
      expect(errorOf(await mcp.call('get_item', { id: sub.id }))).toMatchObject({ code: 'not_found' });
      const listed = structured(await mcp.call('list_tasks', { listId: world.listDirect, filters: { showClosed: true }, limit: 100 }), ListTasksToolOutput);
      expect(listed.items.map((item) => item.id)).not.toContain(top.id);
      expect(structured(await mcp.call('search', { q: 'skunk' }), SearchToolOutput).items.map((item) => item.ref)).toEqual([neighbour.ref]);
      expect(structured(await mcp.call('get_context', { ref: neighbour.ref }), GetContextToolOutput).neighbors).toEqual([]);

      await core.restoreFromTrash(world.fx.ctx, top.id, nextKey());

      expect(structured(await mcp.call('list_tasks', { listId: world.listDirect, filters: { showClosed: true }, limit: 100 }), ListTasksToolOutput).items.map((item) => item.id)).toContain(top.id);
    } finally {
      await mcp.close();
    }
  });
});
