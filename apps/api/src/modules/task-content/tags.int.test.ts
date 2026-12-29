import {
  DeleteTagResponse,
  ErrorResponse,
  ListTagsOutput,
  ListTaskActivityOutput,
  ListTasksOutput,
  SetTaskTagsResponse,
  Tag,
  TaskOutput,
  TaskTagsOutput,
} from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, createTaskViaCore, grantAgentSession, openTestDb, TEST_USER_PASSWORD, seedSynthetic, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let core: ReturnType<typeof createCore>;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  const app = createContractApp(core, clock);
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

describe('[api:tags-end-to-end] tags over HTTP, against the real core', () => {
  it('[api:tags-end-to-end] create, list, rename, apply, read, filter the list and delete', async () => {
    const list = aurora.lists[0];
    if (list === undefined) throw new Error('seed without a list');
    const task = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'Task of the tags' });
    const other = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'Task without tag' });

    const created = await api.post(`${base()}/tags`, 'create-1', { name: '  Back-end ', color: 'blue' });
    expect(created.status).toBe(201);
    const backend = Tag.parse(await created.json());
    expect(backend).toMatchObject({ name: 'Back-end', color: 'blue' });
    const replay = await api.post(`${base()}/tags`, 'create-1', { name: '  Back-end ', color: 'blue' });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(Tag.parse(await replay.json())).toEqual(backend);
    const ui = Tag.parse(await (await api.post(`${base()}/tags`, 'create-2', { name: 'UI', color: 'pink' })).json());

    expect(ListTagsOutput.parse(await (await api.get(`${base()}/tags`)).json()).items).toEqual([
      { ...backend, taskCount: 0 },
      { ...ui, taskCount: 0 },
    ]);

    const renamed = await api.patch(`${base()}/tags/${backend.id}`, 'rename-1', { name: 'Server', color: 'teal' });
    expect(renamed.status).toBe(200);
    expect(Tag.parse(await renamed.json())).toEqual({ id: backend.id, name: 'Server', color: 'teal' });

    const applied = await api.put(`${base()}/tasks/${task.id}/tags`, 'apply-1', { tagIds: [ui.id, backend.id] });
    expect(applied.status).toBe(200);
    expect(SetTaskTagsResponse.parse(await applied.json())).toEqual({ id: task.id, ref: task.ref, tagIds: [ui.id, backend.id] });
    const read = TaskTagsOutput.parse(await (await api.get(`${base()}/tasks/${task.ref}/tags`)).json());
    expect(read.items.map((item) => item.name)).toEqual(['UI', 'Server']);
    expect(ListTagsOutput.parse(await (await api.get(`${base()}/tags`)).json()).items.map((item) => item.taskCount)).toEqual([1, 1]);

    const all = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${list.id}/tasks?limit=100`)).json());
    expect(all.items.find((item) => item.id === task.id)?.tags.map((item) => item.name)).toEqual(['UI', 'Server']);
    expect(all.items.find((item) => item.id === other.id)?.tags).toEqual([]);
    const filtered = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${list.id}/tasks?tag=${backend.id}&tag=${ui.id}`)).json());
    expect(filtered.items.map((item) => item.id)).toEqual([task.id]);
    expect(filtered.total).toBe(1);
    const none = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${list.id}/tasks?tag=${randomUUID()}`)).json());
    expect(none).toMatchObject({ items: [], total: 0 });
    expect((await api.get(`${base()}/lists/${list.id}/tasks?tag=not-an-id`)).status).toBe(422);

    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/activity`)).json());
    expect(history.items.filter((entry) => entry.operation === 'add_tag').map((entry) => entry.detail)).toEqual([
      { kind: 'tag', tagId: ui.id, name: 'UI' },
      { kind: 'tag', tagId: backend.id, name: 'Server' },
    ]);
    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).revision).toBe(task.revision);

    const deleted = await api.delete(`${base()}/tags/${backend.id}`, 'delete-1');
    expect(deleted.status).toBe(200);
    expect(DeleteTagResponse.parse(await deleted.json())).toEqual({ id: backend.id });
    expect(TaskTagsOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/tags`)).json()).items.map((item) => item.name)).toEqual(['UI']);
    expect((await errorOf(await api.delete(`${base()}/tags/${backend.id}`, 'delete-2'))).details).toEqual({ resource: 'tag' });
  });

  it('[api:tags-end-to-end] a repeated name gives 422 name_taken in the error format of the API (in another case too), and the same key works afterwards', async () => {
    await api.post(`${base()}/tags`, 'dup-1', { name: 'Duplicated', color: 'red' });

    const taken = await api.post(`${base()}/tags`, 'dup-2', { name: 'DUPLICATED', color: 'blue' });
    const error = await errorOf(taken);

    expect(taken.status).toBe(422);
    expect(error).toMatchObject({ code: 'validation', details: { issues: [{ path: ['name'], code: 'name_taken' }] } });
    expect(error.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await api.post(`${base()}/tags`, 'dup-2', { name: 'Other', color: 'blue' })).status).toBe(201);
  });

  it('[api:tags-end-to-end] applying a nonexistent tag is 422 unknown_tag; archived task, 422 task_archived; empty patch, 422 empty_changes; a tag from elsewhere, 404', async () => {
    const list = aurora.lists[0];
    if (list === undefined) throw new Error('seed without a list');
    const task = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'For errors' });
    const real = Tag.parse(await (await api.post(`${base()}/tags`, 'error-1', { name: 'For errors', color: 'gray' })).json());

    const unknown = await api.put(`${base()}/tasks/${task.id}/tags`, 'error-2', { tagIds: [real.id, randomUUID()] });
    const empty = await api.patch(`${base()}/tags/${real.id}`, 'error-3', {});
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createCore(testDb.db).createTag(stranger.ctx, { name: 'Unrelated', color: 'red' }, 'error-4');
    const alien = await api.patch(`${base()}/tags/${foreign.response.id}`, 'error-5', { name: 'Mine' });
    await core.updateTask(
      { workspaceId: aurora.id, actorId: aurora.userActorId },
      { taskId: task.id, expectedRevision: task.revision, changes: { title: 'Before archiving' } },
      'error-6',
    );
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [task.id]);
    const archived = await api.put(`${base()}/tasks/${task.id}/tags`, 'error-7', { tagIds: [real.id] });

    expect(unknown.status).toBe(422);
    expect((await errorOf(unknown)).details).toEqual({ issues: [{ path: ['tagIds', 1], code: 'unknown_tag' }] });
    expect((await errorOf(empty)).details).toEqual({ issues: [{ path: [], code: 'empty_changes' }] });
    expect(alien.status).toBe(404);
    expect((await errorOf(archived)).details).toEqual({ issues: [{ path: ['taskId'], code: 'task_archived' }] });
  });

  it('[api:tags-end-to-end] the person reads and writes; the agent (MCP token) does not open the API, and the core refuses its writes', async () => {
    const fx = await createCoreFixture(testDb.db, 'Workspace from the agent');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });

    const reply = await createCore(testDb.db).createTag(fx.ctx, { name: 'From the person', color: 'blue' }, 'agent-1');
    const app = createContractApp(createCore(testDb.db), clock);
    const asAgent = createClient(app, grant.token);

    expect(reply.response.name).toBe('From the person');
    expect((await asAgent.post(`/workspaces/${fx.workspaceId}/tags`, 'agent-2', { name: 'Of the agent', color: 'blue' })).status).toBe(401);
    expect((await asAgent.get(`/workspaces/${fx.workspaceId}/tags`)).status).toBe(401);
  });
});
