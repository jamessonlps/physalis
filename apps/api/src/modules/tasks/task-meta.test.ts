import { ActorId, ErrorResponse, ListSubtasksOutput, ListTaskActivityOutput, ListTasksOutput, MyWorkOutput, SearchTasksPage, TaskOutput, TaskSummary } from '@physalis/contracts';
import type { ApiCore, Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, SEARCH_HIT, SUMMARY, TASK, WORKSPACE_ID, brokenActivityEntry, brokenTask, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const AGENT = ActorId.parse('019a0000-0000-7000-8000-000000001003');
const SESSION_ID = '019a0000-0000-7000-8000-000000001401';
const KEY = { 'Idempotency-Key': 'key-1' };

function patch(body: unknown): [string, RequestInit] {
  return [`${BASE}/tasks/${TASK.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...BEARER, ...KEY }, body: JSON.stringify(body) }];
}

describe('[api:last-changed-by] updatedByActorId in the responses', () => {
  it('[api:last-changed-by] reading, creating and editing the task return who last changed it: a person, an agent, or null', async () => {
    const byAgent = { ...TASK, updatedByActorId: AGENT };
    const unknown = { ...TASK, updatedByActorId: null };
    const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(byAgent));
    const createTaskAndRead = vi.fn<ApiCore['createTaskAndRead']>(() => Promise.resolve({ task: byAgent, replayed: false }));
    const updateTaskAndRead = vi.fn<ApiCore['updateTaskAndRead']>(() => Promise.resolve({ task: byAgent, spawnedRef: null, replayed: false }));
    const { app } = createTestApp({ core: { getTask, createTaskAndRead, updateTaskAndRead } });

    const read = await app.request(`${BASE}/tasks/TASK-1`, { headers: BEARER });
    const created = await app.request(`${BASE}/tasks`, jsonInit({ listId: TASK.listId, title: 'Review it' }, { ...BEARER, ...KEY }));
    const edited = await app.request(...patch({ expectedRevision: 1, changes: { title: 'New' } }));
    getTask.mockResolvedValue(unknown);
    const withoutActivity = await app.request(`${BASE}/tasks/TASK-1`, { headers: BEARER });
    getTask.mockResolvedValue(TASK);
    const byPerson = await app.request(`${BASE}/tasks/TASK-1`, { headers: BEARER });

    expect(TaskOutput.parse(await read.json()).updatedByActorId).toBe(AGENT);
    expect(TaskOutput.parse(await created.json()).updatedByActorId).toBe(AGENT);
    expect(TaskOutput.parse(await edited.json()).updatedByActorId).toBe(AGENT);
    expect(TaskOutput.parse(await withoutActivity.json()).updatedByActorId).toBeNull();
    expect(TaskOutput.parse(await byPerson.json()).updatedByActorId).toBe(ACTOR_ID);
  });

  it('[api:last-changed-by] the lists’ row, the subtasks and "My work" carry each task’s updatedByActorId', async () => {
    const second = TaskSummary.parse({ ...SUMMARY, id: '019a0000-0000-7000-8000-000000001202', ref: 'TASK-2', updatedByActorId: AGENT });
    const third = TaskSummary.parse({ ...SUMMARY, id: '019a0000-0000-7000-8000-000000001203', ref: 'TASK-3', updatedByActorId: null });
    const items = [SUMMARY, second, third];
    const listTasks = vi.fn<Core['listTasks']>(() => Promise.resolve({ items, nextCursor: null, total: 3 }));
    const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(TASK));
    const listSubtasks = vi.fn<Core['listSubtasks']>(() => Promise.resolve({ items }));
    const getMyWork = vi.fn<Core['getMyWork']>(() => Promise.resolve({ weekStart: '2026-11-08', weekEnd: '2026-11-14', overdue: { items: [second], total: 1 }, week: { items: [third], total: 1 }, done: { items: [SUMMARY], total: 1 } }));
    const { app } = createTestApp({ core: { listTasks, getTask, listSubtasks, getMyWork } });

    const list = await app.request(`${BASE}/lists/${TASK.listId}/tasks`, { headers: BEARER });
    const subtasks = await app.request(`${BASE}/tasks/TASK-1/subtasks`, { headers: BEARER });
    const work = await app.request(`${BASE}/my-work?today=2026-11-10&weekStart=2026-11-08`, { headers: BEARER });

    const authors = (rows: readonly TaskSummary[]) => rows.map((row) => row.updatedByActorId);
    expect(authors(ListTasksOutput.parse(await list.json()).items)).toEqual([ACTOR_ID, AGENT, null]);
    expect(authors(ListSubtasksOutput.parse(await subtasks.json()).items)).toEqual([ACTOR_ID, AGENT, null]);
    const mine = MyWorkOutput.parse(await work.json());
    expect([authors(mine.overdue.items), authors(mine.week.items), authors(mine.done.items)]).toEqual([[AGENT], [null], [ACTOR_ID]]);
  });

  it('[api:last-changed-by] the search result carries each task’s updatedByActorId', async () => {
    const hit = SEARCH_HIT;
    const searchTasks = vi.fn<Core['searchTasks']>(() =>
      Promise.resolve({ items: [{ ...hit, updatedByActorId: AGENT }, { ...hit, updatedByActorId: null }], nextCursor: null }),
    );
    const { app } = createTestApp({ core: { searchTasks } });

    const response = await app.request(`${BASE}/search/tasks?q=review`, { headers: BEARER });

    expect(SearchTasksPage.parse(await response.json()).items.map((item) => item.updatedByActorId)).toEqual([AGENT, null]);
  });

  it('[api:last-changed-by] a core response without updatedByActorId is refused by the API’s check (500), because the document requires it', async () => {
    const { app, logs } = createTestApp({ core: { getTask: () => Promise.resolve(brokenTask({ updatedByActorId: undefined })) } });

    const response = await app.request(`${BASE}/tasks/TASK-1`, { headers: BEARER });

    expect(response.status).toBe(500);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('internal');
    expect(logs.text()).toContain('updatedByActorId: invalid_type');
  });
});

describe('[api:session-in-activity] the session of each history item', () => {
  const ENTRY = {
    id: '019a0000-0000-7000-8000-000000009001',
    operation: 'update_task',
    revision: 2,
    createdAt: '2026-11-07T12:00:00.000Z',
    actor: { id: AGENT, kind: 'agent', name: 'Claude Code' },
    changes: [{ field: 'title', from: 'A', to: 'B' }],
    detail: null,
  } as const;

  it('[api:session-in-activity] each item carries the session (id and name) when an agent wrote it, and null when it was the person', async () => {
    const page = ListTaskActivityOutput.parse({
      items: [
        { ...ENTRY, session: { id: SESSION_ID, name: 'Import of the tasks' } },
        { ...ENTRY, id: '019a0000-0000-7000-8000-000000009002', actor: { id: ACTOR_ID, kind: 'user', name: 'Dev' }, session: null },
      ],
      nextCursor: null,
    });
    const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(TASK));
    const listTaskActivity = vi.fn<Core['listTaskActivity']>(() => Promise.resolve(page));
    const { app } = createTestApp({ core: { getTask, listTaskActivity } });

    const response = await app.request(`${BASE}/tasks/TASK-1/activity`, { headers: BEARER });

    expect(response.status).toBe(200);
    const body = ListTaskActivityOutput.parse(await response.json());
    expect(body.items.map((item) => item.session)).toEqual([{ id: SESSION_ID, name: 'Import of the tasks' }, null]);
  });

  it('[api:session-in-activity] an item without the session field is refused by the API’s check (500), because the document requires it', async () => {
    const withoutSession = brokenActivityEntry(ListTaskActivityOutput.shape.items.element.parse({ ...ENTRY, session: null }), { session: undefined });
    const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(TASK));
    const listTaskActivity = vi.fn<Core['listTaskActivity']>(() => Promise.resolve({ items: [withoutSession], nextCursor: null }));
    const { app, logs } = createTestApp({ core: { getTask, listTaskActivity } });

    const response = await app.request(`${BASE}/tasks/TASK-1/activity`, { headers: BEARER });

    expect(response.status).toBe(500);
    expect(logs.text()).toContain('items.0.session');
  });
});
