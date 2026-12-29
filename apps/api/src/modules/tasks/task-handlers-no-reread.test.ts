import { Comment, DeleteCommentResponse, FavoriteWriteResponse, TaskOutput, TaskRef } from '@physalis/contracts';
import type { ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, SUMMARY, TASK, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const KEY = 'no-reread-1';
const COMMENT_ID = '019a0000-0000-7000-8000-000000006001';
const COMMENT = Comment.parse({
  id: COMMENT_ID,
  taskId: TASK.id,
  author: { id: ACTOR_ID, kind: 'user', name: 'Dev' },
  session: null,
  bodyMd: 'Text',
  createdAt: '2026-11-06T12:00:00.000Z',
  editedAt: null,
});
const FAVORITE_ON = FavoriteWriteResponse.parse({ kind: 'task', id: TASK.id, favorite: true });
const FAVORITE_OFF = FavoriteWriteResponse.parse({ kind: 'task', id: TASK.id, favorite: false });
const UpdatedTask = TaskOutput.extend({ spawnedRef: TaskRef.nullable() });

function request(method: string, url: string, body?: unknown): [string, RequestInit] {
  const headers = { ...BEARER, 'Idempotency-Key': KEY, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) };
  return [url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }];
}

function create(replayed = false) {
  const core = {
    getTask: vi.fn<ApiCore['getTask']>(() => Promise.resolve(TASK)),
    createTask: vi.fn<ApiCore['createTask']>(),
    updateTask: vi.fn<ApiCore['updateTask']>(),
    createTaskAndRead: vi.fn<ApiCore['createTaskAndRead']>(() => Promise.resolve({ task: TASK, replayed })),
    updateTaskAndRead: vi.fn<ApiCore['updateTaskAndRead']>(() => Promise.resolve({ task: { ...TASK, revision: 2 }, spawnedRef: TaskRef.parse('TASK-9'), replayed })),
    listComments: vi.fn<ApiCore['listComments']>(() => Promise.resolve({ items: [COMMENT], nextCursor: null })),
    addComment: vi.fn<ApiCore['addComment']>(() => Promise.resolve({ response: COMMENT, replayed })),
    editComment: vi.fn<ApiCore['editComment']>(() => Promise.resolve({ response: COMMENT, replayed })),
    deleteComment: vi.fn<ApiCore['deleteComment']>(() => Promise.resolve({ response: DeleteCommentResponse.parse({ id: COMMENT_ID }), replayed })),
    listSubtasks: vi.fn<ApiCore['listSubtasks']>(() => Promise.resolve({ items: [SUMMARY] })),
    listTaskActivity: vi.fn<ApiCore['listTaskActivity']>(() => Promise.resolve({ items: [], nextCursor: null })),
    setFavorite: vi.fn<ApiCore['setFavorite']>(() => Promise.resolve({ response: FAVORITE_ON, replayed })),
    unsetFavorite: vi.fn<ApiCore['unsetFavorite']>(() => Promise.resolve({ response: FAVORITE_OFF, replayed })),
  };
  return { ...createTestApp({ core }), core };
}

describe('[api:task-handlers-no-reread] the task handlers call the core once, with the route task as it came', () => {
  it('[api:task-handlers-no-reread] the eight handlers by id or ref pass the route task to the core as it came and never call getTask', async () => {
    for (const task of [TASK.id, 'TASK-1', 'task-1']) {
      const { app, core } = create();
      const responses = [
        await app.request(...request('GET', `${BASE}/tasks/${task}/comments?limit=5`)),
        await app.request(...request('POST', `${BASE}/tasks/${task}/comments`, { bodyMd: 'Text' })),
        await app.request(...request('PATCH', `${BASE}/tasks/${task}/comments/${COMMENT_ID}`, { bodyMd: 'Text' })),
        await app.request(...request('DELETE', `${BASE}/tasks/${task}/comments/${COMMENT_ID}`)),
        await app.request(...request('GET', `${BASE}/tasks/${task}/subtasks`)),
        await app.request(...request('GET', `${BASE}/tasks/${task}/activity`)),
        await app.request(...request('PUT', `${BASE}/favorites/tasks/${task}`)),
        await app.request(...request('DELETE', `${BASE}/favorites/tasks/${task}`)),
      ];

      expect(responses.map((response) => response.status), task).toEqual([200, 201, 200, 200, 200, 200, 200, 200]);
      expect(core.listComments.mock.calls.map((call) => [call[1], call[2]])).toEqual([[task, { limit: 5 }]]);
      expect(core.addComment.mock.calls.map((call) => call.slice(1))).toEqual([[task, { bodyMd: 'Text' }, KEY]]);
      expect(core.editComment.mock.calls.map((call) => call.slice(1))).toEqual([[task, COMMENT_ID, { bodyMd: 'Text' }, KEY]]);
      expect(core.deleteComment.mock.calls.map((call) => call.slice(1))).toEqual([[task, COMMENT_ID, KEY]]);
      expect(core.listSubtasks.mock.calls.map((call) => call[1])).toEqual([task]);
      expect(core.listTaskActivity.mock.calls.map((call) => [call[1], call[2]])).toEqual([[task, {}]]);
      expect(core.setFavorite.mock.calls.map((call) => call.slice(1))).toEqual([[{ kind: 'task', id: task }, KEY]]);
      expect(core.unsetFavorite.mock.calls.map((call) => call.slice(1))).toEqual([[{ kind: 'task', id: task }, KEY]]);
      expect(core.getTask).not.toHaveBeenCalled();
      expect(await responses[6]?.json()).toEqual(FAVORITE_ON);
    }
  });

  it('[api:task-handlers-no-reread] POST /tasks answers 201 with the task of createTaskAndRead, and 200 with Idempotency-Replayed on the repeat', async () => {
    for (const replayed of [false, true]) {
      const { app, core } = create(replayed);

      const response = await app.request(...request('POST', `${BASE}/tasks`, { listId: TASK.listId, title: 'Review it' }));

      expect(response.status).toBe(replayed ? 200 : 201);
      expect(response.headers.get('Idempotency-Replayed')).toBe(replayed ? 'true' : null);
      expect(TaskOutput.parse(await response.json())).toEqual(TASK);
      expect(core.createTaskAndRead.mock.calls.map((call) => call.slice(1))).toEqual([[{ listId: TASK.listId, title: 'Review it' }, KEY]]);
      expect(core.createTaskAndRead.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
      expect([core.createTask, core.getTask].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
    }
  });

  it('[api:task-handlers-no-reread] PATCH /tasks/{id} answers the task of updateTaskAndRead with its spawnedRef, and Idempotency-Replayed on the repeat', async () => {
    for (const replayed of [false, true]) {
      const { app, core } = create(replayed);

      const response = await app.request(...request('PATCH', `${BASE}/tasks/${TASK.id}`, { expectedRevision: 1, changes: { title: 'New' } }));

      expect(response.status).toBe(200);
      expect(response.headers.get('Idempotency-Replayed')).toBe(replayed ? 'true' : null);
      expect(UpdatedTask.parse(await response.json())).toEqual({ ...TASK, revision: 2, spawnedRef: 'TASK-9' });
      expect(core.updateTaskAndRead.mock.calls.map((call) => call.slice(1))).toEqual([[{ taskId: TASK.id, expectedRevision: 1, changes: { title: 'New' } }, KEY]]);
      expect([core.updateTask, core.getTask].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
    }
  });
});
