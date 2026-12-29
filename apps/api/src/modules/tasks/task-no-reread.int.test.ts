import { Comment, ErrorResponse, TaskOutput, TaskRef } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';
import { checkOpenApi } from '../../platform/openapi/file.ts';
import { createClient, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const UpdatedTask = TaskOutput.extend({ spawnedRef: TaskRef.nullable() });

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let keyCount = 0;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createApp({ core: createCore(testDb.db), ai: TEST_AI, clock: movableClock(new Date('2026-11-06T12:00:00.000Z')), config: TEST_CONFIG, logger: memoryLogger().logger });
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;
const nextKey = () => {
  keyCount += 1;
  return `no-reread-${String(keyCount)}`;
};

function firstList() {
  const list = aurora.lists[0];
  if (list === undefined) throw new Error('seed without a list');
  return list;
}

function newTask(title: string, parentTaskId?: string) {
  return createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: firstList().id, title, ...(parentTaskId === undefined ? {} : { parentTaskId }) });
}

async function readTask(id: string): Promise<TaskOutput> {
  return TaskOutput.parse(await (await api.get(`${base()}/tasks/${id}`)).json());
}

async function seen(response: Response) {
  return { status: response.status, body: await response.json(), contentType: response.headers.get('Content-Type'), replayed: response.headers.get('Idempotency-Replayed') };
}

describe('[api:task-write-returns-read] POST and PATCH answer the task as the GET reads it', () => {
  it('[api:task-write-returns-read] the body of the POST and of the PATCH is the body of the GET right after; the repeat is 200 with Idempotency-Replayed and the task read now', async () => {
    const createKey = nextKey();
    const input = { listId: firstList().id, title: '  Write the report  ', priority: 'high', dueDate: '2099-04-01' };
    const created = await api.post(`${base()}/tasks`, createKey, input);
    expect(created.status).toBe(201);
    expect(created.headers.get('Idempotency-Replayed')).toBeNull();
    const task = TaskOutput.parse(await created.json());
    expect(task).toEqual(await readTask(task.id));
    expect(task).toMatchObject({ title: 'Write the report', revision: 1, updatedByActorId: aurora.userActorId });

    const updateKey = nextKey();
    const update = { expectedRevision: 1, changes: { title: 'Write the report final' } };
    const updated = await api.patch(`${base()}/tasks/${task.id}`, updateKey, update);
    expect(updated.status).toBe(200);
    expect(updated.headers.get('Idempotency-Replayed')).toBeNull();
    const { spawnedRef, ...afterUpdate } = UpdatedTask.parse(await updated.json());
    expect(spawnedRef).toBeNull();
    expect(afterUpdate).toEqual(await readTask(task.id));
    expect(afterUpdate.revision).toBe(2);

    await api.patch(`${base()}/tasks/${task.id}`, nextKey(), { expectedRevision: 2, changes: { priority: 'urgent' } });
    const now = await readTask(task.id);
    const createdAgain = await api.post(`${base()}/tasks`, createKey, input);
    expect(createdAgain.status).toBe(200);
    expect(createdAgain.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskOutput.parse(await createdAgain.json())).toEqual(now);
    const updatedAgain = await api.patch(`${base()}/tasks/${task.id}`, updateKey, update);
    expect(updatedAgain.status).toBe(200);
    expect(updatedAgain.headers.get('Idempotency-Replayed')).toBe('true');
    expect(UpdatedTask.parse(await updatedAgain.json())).toEqual({ ...now, spawnedRef: null });
    expect(now.revision).toBe(3);
  });

  it('[api:task-write-returns-read] the PATCH that closes a recurring task carries the spawnedRef of the next occurrence, with the task read after it', async () => {
    const task = TaskOutput.parse(await (await api.post(`${base()}/tasks`, nextKey(), { listId: firstList().id, title: 'Water the plants', dueDate: '2099-04-02' })).json());
    expect((await api.put(`${base()}/tasks/${task.id}/recurrence`, nextKey(), { recurrence: { rule: { kind: 'daily' }, from: 'due' } })).status).toBe(200);

    const closed = await api.patch(`${base()}/tasks/${task.id}`, nextKey(), { expectedRevision: 1, changes: { statusId: firstList().statusIds.closed } });

    expect(closed.status).toBe(200);
    const { spawnedRef, ...after } = UpdatedTask.parse(await closed.json());
    expect(after).toEqual(await readTask(task.id));
    expect(after.statusId).toBe(firstList().statusIds.closed);
    expect(spawnedRef).not.toBeNull();
    expect(await readTask(spawnedRef ?? '')).toMatchObject({ title: 'Water the plants', dueDate: '2099-04-03' });
  });

  it('[api:task-write-returns-read] the stored openapi.json is still the one the routes generate', () => {
    expect(checkOpenApi(readFileSync(new URL('../../../openapi.json', import.meta.url), 'utf8'), createOpenApiDocument())).toEqual({ ok: true });
  });
});

describe('[api:task-idorref-routes] the eight routes that take a task answer by ref what they answer by id', () => {
  it('[api:task-idorref-routes] the three reads by ref give the status, body and headers they give by id', async () => {
    const task = await newTask('Read by ref');
    await newTask('Subtask read by ref', task.id);
    await api.post(`${base()}/tasks/${task.id}/comments`, nextKey(), { bodyMd: 'A comment' });
    for (const path of ['comments?limit=1', 'subtasks', 'activity?limit=1']) {
      const byId = await seen(await api.get(`${base()}/tasks/${task.id}/${path}`));
      expect(byId.status, path).toBe(200);
      for (const ref of [task.ref, task.ref.toLowerCase()]) expect(await seen(await api.get(`${base()}/tasks/${ref}/${path}`)), `${path} ${ref}`).toEqual(byId);
    }
  });

  it('[api:task-idorref-routes] the five writes by ref give what they give by id, and the repeat by ref is 200 with Idempotency-Replayed', async () => {
    const task = await newTask('Write by ref');
    const url = (locator: string) => `${base()}/tasks/${locator}/comments`;
    const shape = (value: unknown) => {
      const comment = Comment.parse(value);
      return { taskId: comment.taskId, author: comment.author, session: comment.session, bodyMd: comment.bodyMd, edited: comment.editedAt !== null };
    };

    const addKey = nextKey();
    const byRef = await api.post(url(task.ref), addKey, { bodyMd: 'Text' });
    const byId = await api.post(url(task.id), nextKey(), { bodyMd: 'Text' });
    const [addedByRef, addedById] = [Comment.parse(await byRef.json()), Comment.parse(await byId.json())];
    expect([byRef.status, byId.status]).toEqual([201, 201]);
    expect(shape(addedByRef)).toEqual(shape(addedById));
    expect(addedByRef.taskId).toBe(task.id);
    const repeat = await api.post(url(task.ref), addKey, { bodyMd: 'Text' });
    expect([repeat.status, repeat.headers.get('Idempotency-Replayed')]).toEqual([200, 'true']);
    expect(Comment.parse(await repeat.json())).toEqual(addedByRef);

    const editedByRef = await seen(await api.patch(`${url(task.ref)}/${addedByRef.id}`, nextKey(), { bodyMd: 'Edited' }));
    const editedById = await seen(await api.patch(`${url(task.id)}/${addedById.id}`, nextKey(), { bodyMd: 'Edited' }));
    expect({ ...editedByRef, body: shape(editedByRef.body) }).toEqual({ ...editedById, body: shape(editedById.body) });
    expect(editedByRef.status).toBe(200);

    const deletedByRef = await seen(await api.delete(`${url(task.ref)}/${addedByRef.id}`, nextKey()));
    const deletedById = await seen(await api.delete(`${url(task.id)}/${addedById.id}`, nextKey()));
    expect(deletedByRef).toEqual({ ...deletedById, body: { id: addedByRef.id } });

    const favorite = `${base()}/favorites/tasks`;
    const setByRef = await seen(await api.put(`${favorite}/${task.ref}`, nextKey(), undefined));
    const setById = await seen(await api.put(`${favorite}/${task.id}`, nextKey(), undefined));
    expect(setByRef).toEqual(setById);
    expect(setByRef).toMatchObject({ status: 200, body: { kind: 'task', id: task.id, favorite: true }, replayed: null });
    const unsetByRef = await seen(await api.delete(`${favorite}/${task.ref.toLowerCase()}`, nextKey()));
    const unsetById = await seen(await api.delete(`${favorite}/${task.id}`, nextKey()));
    expect(unsetByRef).toEqual(unsetById);
    expect(unsetByRef.body).toEqual({ kind: 'task', id: task.id, favorite: false });
  });

  it('[api:task-idorref-routes] a ref that does not exist is the 404 of task, and text that is neither an id nor a ref is the 422 invalid_locator, on the eight routes', async () => {
    const commentId = '019a0000-0000-7000-8000-00000000c0de';
    const calls = (locator: string) => [
      () => api.get(`${base()}/tasks/${locator}/comments`),
      () => api.post(`${base()}/tasks/${locator}/comments`, nextKey(), { bodyMd: 'x' }),
      () => api.patch(`${base()}/tasks/${locator}/comments/${commentId}`, nextKey(), { bodyMd: 'x' }),
      () => api.delete(`${base()}/tasks/${locator}/comments/${commentId}`, nextKey()),
      () => api.get(`${base()}/tasks/${locator}/subtasks`),
      () => api.get(`${base()}/tasks/${locator}/activity`),
      () => api.put(`${base()}/favorites/tasks/${locator}`, nextKey(), undefined),
      () => api.delete(`${base()}/favorites/tasks/${locator}`, nextKey()),
    ];
    for (const call of calls('TASK-99999')) {
      const response = await call();
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    }
    for (const call of calls('not-an-id')) {
      const response = await call();
      expect(response.status).toBe(422);
      expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'validation', details: { issues: [{ path: ['task'], code: 'invalid_locator' }] } });
    }
  });
});
