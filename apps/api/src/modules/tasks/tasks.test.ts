import { ErrorResponse, SearchTasksPage, TaskOutput } from '@physalis/contracts';
import type { ApiCore, Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, OTHER_WORKSPACE_ID, SEARCH_HIT, TASK, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const TASKS = `/workspaces/${WORKSPACE_ID}/tasks`;
const CREATED = { response: { id: TASK.id, ref: TASK.ref, revision: 1 }, replayed: false } as const;
const KEY = { 'Idempotency-Key': 'key-1' };

function create(overrides: Partial<ApiCore> = {}) {
  const createTask = vi.fn<Core['createTask']>(() => Promise.resolve(CREATED));
  const createTaskAndRead = vi.fn<ApiCore['createTaskAndRead']>(() => Promise.resolve({ task: TASK, replayed: false }));
  const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(TASK));
  return { ...createTestApp({ core: { createTask, createTaskAndRead, getTask, ...overrides } }), createTask, createTaskAndRead, getTask };
}

describe('tasks and search', () => {
  it('create returns 201 with the task read back after creation, without the replay header', async () => {
    const { app, createTask, createTaskAndRead, getTask } = create();

    const response = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: '  Review it  ' }, { ...BEARER, ...KEY }));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(TaskOutput.parse(await response.json())).toEqual(TASK);
    const traceId = response.headers.get('X-Trace-Id');
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId };
    expect(createTaskAndRead).toHaveBeenCalledWith(ctx, { listId: TASK.listId, title: 'Review it' }, 'key-1');
    expect(createTask).not.toHaveBeenCalled();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('the body’s type and priority reach the core as sent, and the response carries the type of the task read back', async () => {
    const bug = { ...TASK, taskType: 'bug' as const };
    const { app, createTaskAndRead } = create();
    createTaskAndRead.mockResolvedValue({ task: bug, replayed: false });

    const response = await app.request(
      TASKS,
      jsonInit({ listId: TASK.listId, title: 'Fix', taskType: 'bug', priority: 'urgent' }, { ...BEARER, ...KEY }),
    );

    expect(response.status).toBe(201);
    expect(TaskOutput.parse(await response.json()).taskType).toBe('bug');
    expect(createTaskAndRead).toHaveBeenCalledWith(expect.anything(), { listId: TASK.listId, title: 'Fix', taskType: 'bug', priority: 'urgent' }, 'key-1');
  });

  it('the idempotent repeat returns 200 with Idempotency-Replayed: true and the task read back now', async () => {
    const { app, createTaskAndRead, getTask } = create();
    createTaskAndRead.mockResolvedValue({ task: TASK, replayed: true });

    const response = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'Review it' }, { ...BEARER, ...KEY }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskOutput.parse(await response.json())).toEqual(TASK);
    expect(createTaskAndRead).toHaveBeenCalledOnce();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('the workspace and the actor come from the route and the session: extra body fields do not replace them', async () => {
    const { app, createTaskAndRead } = create();

    await app.request(
      TASKS,
      jsonInit({ listId: TASK.listId, title: 'x', workspaceId: OTHER_WORKSPACE_ID, actorId: OTHER_WORKSPACE_ID }, { ...BEARER, ...KEY }),
    );

    expect(createTaskAndRead.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
    expect(createTaskAndRead.mock.calls[0]?.[1]).toEqual({ listId: TASK.listId, title: 'x' });
  });

  it('reading passes the id or the ref to the core, with the workspace context', async () => {
    const { app, getTask } = create();

    const byRef = await app.request(`${TASKS}/TASK-1`, { headers: BEARER });
    const byId = await app.request(`${TASKS}/${TASK.id}`, { headers: BEARER });

    expect(byRef.status).toBe(200);
    expect(TaskOutput.parse(await byRef.json())).toEqual(TASK);
    expect(byId.status).toBe(200);
    expect(getTask.mock.calls.map((call) => call[1])).toEqual(['TASK-1', TASK.id]);
  });

  it('search returns the core’s results', async () => {
    const hit = SEARCH_HIT;
    const withSnippet = { ...hit, snippet: [{ text: 'Check the ', match: false }, { text: 'version', match: true }] };
    const { app } = create({ searchTasks: () => Promise.resolve({ items: [withSnippet, { ...hit, snippet: null }], nextCursor: null }) });

    const response = await app.request(`/workspaces/${WORKSPACE_ID}/search/tasks?q=review`, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(SearchTasksPage.parse(await response.json())).toEqual({ items: [withSnippet, { ...hit, snippet: null }], nextCursor: null });
  });

  it('a workspace the person is not a member of, or that does not exist, returns the same 404, without calling the core', async () => {
    const { app, createTask, createTaskAndRead, getTask } = create({ searchTasks: () => Promise.reject(new Error('should not be called')) });
    const stranger = `/workspaces/${OTHER_WORKSPACE_ID}`;
    const missing = '/workspaces/019a0000-0000-7000-8000-00000000ffff';

    const responses = [
      await app.request(`${stranger}/tasks/TASK-1`, { headers: BEARER }),
      await app.request(`${missing}/tasks/TASK-1`, { headers: BEARER }),
      await app.request(`${stranger}/tasks`, jsonInit({ listId: TASK.listId, title: 'x' }, { ...BEARER, ...KEY })),
      await app.request(`${stranger}/search/tasks?q=x`, { headers: BEARER }),
    ];

    for (const response of responses) {
      expect(response.status).toBe(404);
      const { error } = ErrorResponse.parse(await response.json());
      expect(error).toMatchObject({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
    }
    expect(createTask).not.toHaveBeenCalled();
    expect(createTaskAndRead).not.toHaveBeenCalled();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('the task and search routes require a session', async () => {
    const { app } = create();

    const responses = [
      await app.request(`${TASKS}/TASK-1`),
      await app.request(`/workspaces/${WORKSPACE_ID}/search/tasks?q=x`),
      await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'x' }, KEY)),
    ];

    expect(responses.map((response) => response.status)).toEqual([401, 401, 403]);
    const withBearer = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'x' }, { Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY }));
    expect(withBearer.status).toBe(401);
  });
});
