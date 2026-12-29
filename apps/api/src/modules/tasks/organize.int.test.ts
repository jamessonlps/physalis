import { ErrorResponse, HierarchyOutput, MoveTasksResponse, SetTaskParentResponse, TaskOutput, UndoMoveTasksResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, createList, createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type CoreFixture, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-12T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let stranger: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
let count = 0;
const nextKey = () => `organize-${String((count += 1))}`;

async function freshList(name: string) {
  const { list, notStarted } = await createList(testDb.db, { workspaceId: aurora.id, spaceId: aurora.spaceIds[0], name });
  return { id: list.id, notStarted: notStarted.id };
}

async function createTask(listId: string, title: string, parentTaskId?: string): Promise<TaskOutput> {
  const response = await api.post(`${base(aurora.id)}/tasks`, nextKey(), { listId, title, ...(parentTaskId === undefined ? {} : { parentTaskId }) });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:move] move, undo and reparent over HTTP with the real core', () => {
  it('[api:move] move returns 200 with the validated response; repeating returns the same with Idempotency-Replayed; undo brings everything back', async () => {
    const source = await freshList('Source of the move');
    const destination = await freshList('Destination of the move');
    const mother = await createTask(source.id, 'Parent');
    const child = await createTask(source.id, 'Child', mother.id);
    const body = { tasks: [{ taskId: mother.id, expectedRevision: 1 }], toListId: destination.id };

    const moved = await api.post(`${base(aurora.id)}/tasks/move`, 'move-http', body);
    const replay = await api.post(`${base(aurora.id)}/tasks/move`, 'move-http', body);

    expect(moved.status).toBe(200);
    expect(moved.headers.get('Idempotency-Replayed')).toBeNull();
    const response = MoveTasksResponse.parse(await moved.json());
    expect(response.moved.map((item) => [item.id, item.statusId, item.parentTaskId, item.revision])).toEqual([
      [mother.id, destination.notStarted, null, 2],
      [child.id, destination.notStarted, mother.id, 2],
    ]);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(MoveTasksResponse.parse(await replay.json())).toEqual(response);
    const read = TaskOutput.parse(await (await api.get(`${base(aurora.id)}/tasks/${mother.ref}`)).json());
    expect(read.listId).toBe(destination.id);

    const undo = await api.post(`${base(aurora.id)}/tasks/move/undo`, nextKey(), { moves: response.moved.map((item) => ({ taskId: item.id, revision: item.revision })) });
    expect(undo.status).toBe(200);
    expect(UndoMoveTasksResponse.parse(await undo.json()).items.map((item) => item.effect)).toEqual(['restored', 'restored']);
    expect(TaskOutput.parse(await (await api.get(`${base(aurora.id)}/tasks/${child.id}`)).json())).toMatchObject({ listId: source.id, parentTaskId: mother.id, revision: 3 });
  });

  it('[api:move] reparent by ref: 200 with the new parent; promote; the same key with another request is 409 idempotency; an old revision is 409 revision', async () => {
    const list = await freshList('List to reparent');
    const mother = await createTask(list.id, 'Parent');
    const task = await createTask(list.id, 'Task');

    const nested = await api.post(`${base(aurora.id)}/tasks/${task.ref}/parent`, 'reparent-http', { expectedRevision: 1, parentTaskId: mother.id });
    expect(nested.status).toBe(200);
    expect(SetTaskParentResponse.parse(await nested.json())).toEqual({ id: task.id, ref: task.ref, parentTaskId: mother.id, revision: 2 });

    const reused = await api.post(`${base(aurora.id)}/tasks/${task.id}/parent`, 'reparent-http', { expectedRevision: 2, parentTaskId: null });
    expect(reused.status).toBe(409);
    expect((await errorOf(reused)).details).toEqual({ reason: 'idempotency' });
    const stale = await api.post(`${base(aurora.id)}/tasks/${task.id}/parent`, nextKey(), { expectedRevision: 1, parentTaskId: null });
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).details).toEqual({ reason: 'revision' });
    const promoted = await api.post(`${base(aurora.id)}/tasks/${task.id}/parent`, nextKey(), { expectedRevision: 2, parentTaskId: null });
    expect(promoted.status).toBe(200);
    expect(SetTaskParentResponse.parse(await promoted.json()).parentTaskId).toBeNull();
  });

  it('[api:move] 422 with the core’s codes; 404 for a list, a task and a parent from another workspace; 404 for a workspace that is not the person’s', async () => {
    const list = await freshList('List of refusals');
    const top = await createTask(list.id, 'Top');
    const sub = await createTask(list.id, 'Subtask', top.id);
    const strangerTask = await createTaskViaCore(testDb.db, { ...stranger.ctx, listId: stranger.listId, title: 'Unrelated' });

    const sameList = await api.post(`${base(aurora.id)}/tasks/move`, nextKey(), { tasks: [{ taskId: top.id, expectedRevision: 1 }], toListId: list.id });
    const grandchild = await api.post(`${base(aurora.id)}/tasks`, nextKey(), { listId: list.id, title: 'Grandchild', parentTaskId: sub.id });
    const underSub = await api.post(`${base(aurora.id)}/tasks/${top.id}/parent`, nextKey(), { expectedRevision: 1, parentTaskId: sub.id });
    const foreignList = await api.post(`${base(aurora.id)}/tasks/move`, nextKey(), { tasks: [{ taskId: top.id, expectedRevision: 1 }], toListId: stranger.listId });
    const foreignTask = await api.post(`${base(aurora.id)}/tasks/move/undo`, nextKey(), { moves: [{ taskId: strangerTask.id, revision: 1 }] });
    const foreignMother = await api.post(`${base(aurora.id)}/tasks/${top.id}/parent`, nextKey(), { expectedRevision: 1, parentTaskId: strangerTask.id });
    const foreignWorkspace = await api.post(`${base(stranger.workspaceId)}/tasks/move`, nextKey(), { tasks: [{ taskId: strangerTask.id, expectedRevision: 1 }], toListId: stranger.listId });

    expect(sameList.status).toBe(422);
    expect((await errorOf(sameList)).details?.issues).toEqual([{ path: ['toListId'], code: 'same_list' }]);
    expect(grandchild.status).toBe(422);
    expect((await errorOf(grandchild)).details?.issues).toEqual([{ path: ['parentTaskId'], code: 'parent_is_subtask' }]);
    expect(underSub.status).toBe(422);
    expect((await errorOf(underSub)).details?.issues).toEqual([{ path: ['parentTaskId'], code: 'parent_is_subtask' }]);
    expect([foreignList.status, foreignTask.status, foreignMother.status, foreignWorkspace.status]).toEqual([404, 404, 404, 404]);
    expect((await errorOf(foreignList)).details).toEqual({ resource: 'list' });
    expect((await errorOf(foreignTask)).details).toEqual({ resource: 'task' });
    expect((await errorOf(foreignMother)).details).toEqual({ resource: 'task' });
    expect((await errorOf(foreignWorkspace)).details).toEqual({ resource: 'workspace' });
  });

  it('[api:move] the hierarchy carries isDefault on each status, one default per group', async () => {
    const response = await api.get(`${base(aurora.id)}/hierarchy`);

    expect(response.status).toBe(200);
    const hierarchy = HierarchyOutput.parse(await response.json());
    const lists = hierarchy.spaces.flatMap((space) => [...space.lists, ...space.folders.flatMap((folder) => folder.lists)]);
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) {
      for (const group of ['not_started', 'active', 'closed'] as const) {
        expect(list.statuses.filter((status) => status.group === group && status.isDefault)).toHaveLength(1);
      }
    }
  });
});
