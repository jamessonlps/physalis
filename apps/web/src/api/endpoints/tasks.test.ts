import { it, expect, describe } from 'vitest';
import { TaskOutput, TaskSummary as ApiTaskSummary } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchTask, fetchSubtasks, fetchActivity, createTask, toTaskChanges } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';
const ANA = '00000000-0000-4000-8000-0000000000f3';
const TASK = '00000000-0000-4000-8000-000000000101';
const PARENT = '00000000-0000-4000-8000-000000000102';
const SUB_OPEN = '00000000-0000-4000-8000-000000000103';

const ACTORS = [
  { id: ME, kind: 'user', name: 'John Doe' },
  { id: ANA, kind: 'user', name: 'Ana' },
  { id: CODEX, kind: 'agent', name: 'Codex' },
] as const;

function summary(overrides: Record<string, unknown> = {}) {
  return ApiTaskSummary.parse({
    id: SUB_OPEN,
    ref: 'TASK-12',
    title: 'Replace the shower',
    listId: LIST,
    parentTaskId: null,
    statusId: DOING,
    statusGroup: 'active',
    priority: null,
    taskType: 'bug',
    startDate: '2026-10-27',
    dueDate: '2026-11-09',
    assigneeActorId: ME,
    estimateMinutes: 90,
    position: 'a0',
    revision: 4,
    updatedByActorId: CODEX,
    updatedAt: '2026-11-08T13:00:00.000Z',
    subtasks: { total: 2, closed: 1 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Paint the living room',
    descriptionMd: 'Buy **paint**.',
    listId: LIST,
    parentTaskId: PARENT,
    statusId: TODO,
    taskType: 'task',
    priority: 'high',
    startDate: null,
    dueDate: '2026-12-01',
    assigneeActorId: CODEX,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ANA,
    updatedByActorId: CODEX,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

function entry(
  id: string,
  operation: string,
  revision: number | null,
  actor: (typeof ACTORS)[number],
  at: string,
  changes: unknown[],
  session: { id: string; name: string } | null = null,
) {
  return { id, operation, revision, createdAt: at, actor, session, changes, detail: null };
}

const A1 = '00000000-0000-4000-8000-000000000201';
const A2 = '00000000-0000-4000-8000-000000000202';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

describe('task reads', () => {
  it('reads the task by ref; one that does not exist gives null, and the other errors go on to the caller', async () => {
    const { api, calls } = recordingClient(json(200, task()), apiError(404, 'not_found', { resource: 'task' }), apiError(403, 'forbidden'));

    expect((await fetchTask(api, WS, 'TASK-7'))?.id).toBe(TASK);
    expect(await fetchTask(api, WS, 'TASK-404')).toBeNull();
    expect(await rejectionOf(fetchTask(api, WS, 'TASK-8'))).toMatchObject({ kind: 'forbidden', traceId: TRACE });
    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/tasks/TASK-7`,
      `/api/workspaces/${WS}/tasks/TASK-404`,
      `/api/workspaces/${WS}/tasks/TASK-8`,
    ]);
  });

  it('the subtasks come from GET .../subtasks by the same ref', async () => {
    const { api, calls } = recordingClient(json(200, { items: [summary()] }));

    expect((await fetchSubtasks(api, WS, 'TASK-7')).map((item) => item.ref)).toEqual(['TASK-12']);
    expect(calls[0]?.url).toBe(`/api/workspaces/${WS}/tasks/TASK-7/subtasks`);
  });

  it('the activity follows the cursor to the last page, 100 at a time, without losing or repeating entries', async () => {
    const first = entry(A1, 'create_task', 1, ACTORS[0], '2026-11-01T10:00:00.000Z', []);
    const second = entry(A2, 'update_task', 2, ACTORS[0], '2026-11-01T11:00:00.000Z', [{ field: 'title', from: 'a', to: 'b' }]);
    const { api, calls } = recordingClient(json(200, { items: [first], nextCursor: 'cursor-2' }), json(200, { items: [second], nextCursor: null }));

    const entries = await fetchActivity(api, WS, 'TASK-7');

    expect(entries.map((item) => item.id)).toEqual([A1, A2]);
    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/tasks/TASK-7/activity?limit=100`,
      `/api/workspaces/${WS}/tasks/TASK-7/activity?limit=100&cursor=cursor-2`,
    ]);
  });
});

describe('create task', () => {
  it('sends POST /tasks with Idempotency-Key; priority "No priority" becomes null and the parent goes in parentTaskId', async () => {
    const { api, calls } = recordingClient(json(201, task()), json(201, task()), json(201, task()));

    const created = await createTask(api, WS, {
      listId: LIST,
      title: 'Sand the wall',
      statusId: DOING,
      priority: 'none',
      parentId: TASK,
      dueDate: '2026-11-20',
      descriptionMd: 'With 120-grit sandpaper.',
    });
    await createTask(api, WS, { listId: LIST, title: 'Urgent', priority: 'urgent' });
    await createTask(api, WS, { listId: LIST, title: 'Title only' });

    expect(created.ref).toBe('TASK-7');
    expect(calls).toEqual([
      {
        method: 'POST',
        url: `/api/workspaces/${WS}/tasks`,
        body: { listId: LIST, title: 'Sand the wall', statusId: DOING, priority: null, parentTaskId: TASK, dueDate: '2026-11-20', descriptionMd: 'With 120-grit sandpaper.' },
        key: 'key-1',
      },
      { method: 'POST', url: `/api/workspaces/${WS}/tasks`, body: { listId: LIST, title: 'Urgent', priority: 'urgent' }, key: 'key-2' },
      { method: 'POST', url: `/api/workspaces/${WS}/tasks`, body: { listId: LIST, title: 'Title only' }, key: 'key-3' },
    ]);
  });
});

describe('edit task with the expected revision', () => {
  it('the screen changes become the API changes; tags, fields and recurrence (outside v0.0) are left out', () => {
    expect(
      toTaskChanges({
        title: 'New',
        descriptionMd: 'text',
        statusId: DOING,
        priority: 'none',
        type: 'bug',
        startDate: null,
        dueDate: '2026-11-10',
        assigneeId: CODEX,
        estimateMinutes: 45,
        tagIds: ['tag'],
        fields: { field: 'x' },
        recurrence: null,
      }),
    ).toEqual({
      title: 'New',
      descriptionMd: 'text',
      statusId: DOING,
      priority: null,
      taskType: 'bug',
      startDate: null,
      dueDate: '2026-11-10',
      assigneeActorId: CODEX,
      estimateMinutes: 45,
    });
    expect(toTaskChanges({ priority: 'high', assigneeId: null })).toEqual({ priority: 'high', assigneeActorId: null });
  });
});
