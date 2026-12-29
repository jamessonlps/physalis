import { ErrorResponse, FavoriteWriteResponse, ListFavoritesOutput, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, createTaskViaCore, grantAgentSession, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-16T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  const app = createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: memoryLogger().logger });
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

function seededList(index: number) {
  const list = aurora.lists[index];
  if (list === undefined) throw new Error('seed without a list');
  return list;
}

async function newTask(title: string) {
  return createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: seededList(0).id, title });
}

describe('[api:favorites-lifecycle] favorites over HTTP, against the real core', () => {
  it('[api:favorites-lifecycle] favorite a list and a task by id and by ref, read in order, repeat the key, unfavorite, without changing the task’s revision', async () => {
    const byRef = await newTask('Task added to favorites by ref');
    const byId = await newTask('Task added to favorites by id');
    const list = seededList(0);
    const before = TaskOutput.parse(await (await api.get(`${base()}/tasks/${byRef.id}`)).json());

    const listOn = await api.put(`${base()}/favorites/lists/${list.id}`, 'cycle-1', undefined);
    const refOn = await api.put(`${base()}/favorites/tasks/${byRef.ref}`, 'cycle-2', undefined);
    const idOn = await api.put(`${base()}/favorites/tasks/${byId.id}`, 'cycle-3', undefined);

    expect([listOn.status, refOn.status, idOn.status]).toEqual([200, 200, 200]);
    expect(FavoriteWriteResponse.parse(await listOn.json())).toEqual({ kind: 'list', id: list.id, favorite: true });
    expect(FavoriteWriteResponse.parse(await refOn.json())).toEqual({ kind: 'task', id: byRef.id, favorite: true });
    const replay = await api.put(`${base()}/favorites/tasks/${byRef.ref}`, 'cycle-2', undefined);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(FavoriteWriteResponse.parse(await replay.json())).toEqual({ kind: 'task', id: byRef.id, favorite: true });

    const listed = ListFavoritesOutput.parse(await (await api.get(`${base()}/favorites`)).json());
    expect(listed.lists.map((item) => item.listId)).toEqual([list.id]);
    expect(listed.tasks.map((item) => [item.taskId, item.ref, item.title])).toEqual([
      [byRef.id, byRef.ref, 'Task added to favorites by ref'],
      [byId.id, byId.ref, 'Task added to favorites by id'],
    ]);

    const off = await api.delete(`${base()}/favorites/tasks/${byRef.id}`, 'cycle-4');
    expect(FavoriteWriteResponse.parse(await off.json())).toEqual({ kind: 'task', id: byRef.id, favorite: false });
    expect((await api.delete(`${base()}/favorites/tasks/${byRef.id}`, 'cycle-4')).headers.get('Idempotency-Replayed')).toBe('true');
    const listOff = await api.delete(`${base()}/favorites/lists/${list.id}`, 'cycle-5');
    expect(FavoriteWriteResponse.parse(await listOff.json()).favorite).toBe(false);
    const never = await api.delete(`${base()}/favorites/tasks/${byRef.ref}`, 'cycle-6');
    expect(FavoriteWriteResponse.parse(await never.json()).favorite).toBe(false);

    const rest = ListFavoritesOutput.parse(await (await api.get(`${base()}/favorites`)).json());
    expect(rest.lists).toEqual([]);
    expect(rest.tasks.map((item) => item.taskId)).toEqual([byId.id]);
    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${byRef.id}`)).json()).revision).toBe(before.revision);
  });

  it('[api:favorites-lifecycle] the errors: a task or list that does not exist 404, an archived task 422 when favoriting and when unfavoriting, a key with another request 409, no key 422', async () => {
    const task = await newTask('Task of errors');
    const archived = await newTask('Archived task');
    await api.put(`${base()}/favorites/tasks/${archived.id}`, 'error-0', undefined);
    await api.put(`${base()}/favorites/tasks/${task.id}`, 'error-1', undefined);

    const noTask = await api.put(`${base()}/favorites/tasks/TASK-999999`, 'error-2', undefined);
    const noList = await api.put(`${base()}/favorites/lists/019a0000-0000-7000-8000-00000000ffff`, 'error-3', undefined);
    const clash = await api.put(`${base()}/favorites/tasks/${archived.id}`, 'error-1', undefined);
    const noKey = await api.put(`${base()}/favorites/tasks/${task.id}`, undefined, undefined);
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    const setArchived = await api.put(`${base()}/favorites/tasks/${archived.ref}`, 'error-4', undefined);
    const unsetArchived = await api.delete(`${base()}/favorites/tasks/${archived.ref}`, 'error-5');

    expect(noTask.status).toBe(404);
    expect((await errorOf(noTask)).details).toEqual({ resource: 'task' });
    expect(noList.status).toBe(404);
    expect((await errorOf(noList)).details).toEqual({ resource: 'list' });
    expect(clash.status).toBe(409);
    expect(noKey.status).toBe(422);
    expect(setArchived.status).toBe(422);
    expect((await errorOf(setArchived)).details).toEqual({ issues: [{ path: ['id'], code: 'task_archived' }] });
    expect(unsetArchived.status).toBe(200);
    expect(FavoriteWriteResponse.parse(await unsetArchived.json())).toEqual({ kind: 'task', id: archived.id, favorite: false });
    expect(ListFavoritesOutput.parse(await (await api.get(`${base()}/favorites`)).json()).tasks.map((item) => item.taskId)).toContain(task.id);
  });

  it('[api:favorites-lifecycle] the agent (MCP token) does not open the API, and the core refuses its reads and writes; another workspace returns 404', async () => {
    const core = createCore(testDb.db);
    const fx = await createCoreFixture(testDb.db, 'Workspace of the favorites from the agent');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const fxTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Of the agent' });
    const asAgent = createClient(createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: memoryLogger().logger }), grant.token);

    expect((await asAgent.get(`/workspaces/${fx.workspaceId}/favorites`)).status).toBe(401);
    expect((await asAgent.put(`/workspaces/${fx.workspaceId}/favorites/tasks/${fxTask.id}`, 'agent-1', undefined)).status).toBe(401);
    const agentCtx = { ...fx.ctx, actorId: fx.agentActorId };
    await expect(core.listFavorites(agentCtx)).rejects.toMatchObject({ error: { kind: 'forbidden' } });
    await expect(core.setFavorite(agentCtx, { kind: 'task', id: fxTask.id }, 'agent-2')).rejects.toMatchObject({ error: { kind: 'forbidden' } });
    await expect(core.unsetFavorite(agentCtx, { kind: 'task', id: fxTask.id }, 'agent-3')).rejects.toMatchObject({ error: { kind: 'forbidden' } });

    const foreign = await api.get(`/workspaces/${fx.workspaceId}/favorites`);
    expect(foreign.status).toBe(404);
    expect((await api.put(`/workspaces/${fx.workspaceId}/favorites/tasks/${fxTask.id}`, 'outside-1', undefined)).status).toBe(404);
  });
});
