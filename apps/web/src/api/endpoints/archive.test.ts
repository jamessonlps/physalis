import { it, expect, describe } from 'vitest';
import { ListArchivedTasksOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { toArchiveBody, toRestoreBody, archiveTasks, restoreTasks, fetchArchivedPage, fetchArchiveItems } from './archive';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST = id(10);
const TODO = id(20);
const DONE = id(21);
const ME = id(30);

function summary(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: id(100 + n),
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: LIST,
    parentTaskId: null,
    statusId: DONE,
    statusGroup: 'closed',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: 3,
    updatedByActorId: ME,
    updatedAt: '2026-11-09T10:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  };
}

function taskBody(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: id(100 + n),
    workspaceId: WS,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: n,
    authorActorId: ME,
    updatedByActorId: ME,
    createdAt: '2026-11-06T12:00:00.000Z',
    updatedAt: '2026-11-06T12:00:00.000Z',
    archivedAt: null,
    ...overrides,
  };
}

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: unknown;
}

function scripted(...responses: Response[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const body = init?.body;
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof body === 'string' ? JSON.parse(body) : undefined,
      });
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);
const invalid = (path: unknown[], code: string) => apiError(422, 'validation', { issues: [{ path, code }] });

const ARCHIVE_ITEMS = [{ taskId: id(101), expectedRevision: 3 }];

describe('[web-api:archive] archive and restore', () => {
  it('[web-api:archive] the bodies carry the tasks with the revision (archive) and only the ids (restore)', () => {
    expect(toArchiveBody([{ taskId: id(101), expectedRevision: 3 }, { taskId: id(102), expectedRevision: 1 }])).toEqual({
      tasks: [
        { taskId: id(101), expectedRevision: 3 },
        { taskId: id(102), expectedRevision: 1 },
      ],
    });
    expect(toRestoreBody([id(101), id(102)])).toEqual({ taskIds: [id(101), id(102)] });
  });

  it('[web-api:archive] archive is a POST with Idempotency-Key; the validated response returns everything that was archived, with the ref and the revision', async () => {
    const { api, seen } = scripted(
      json({
        archived: [
          { id: id(101), ref: 'TASK-1', parentTaskId: null, revision: 4 },
          { id: id(102), ref: 'TASK-2', parentTaskId: id(101), revision: 2 },
        ],
      }),
    );

    const result = await archiveTasks(api, WS, ARCHIVE_ITEMS);

    expect(result).toEqual({
      ok: true,
      archived: [
        { id: id(101), ref: 'TASK-1', revision: 4 },
        { id: id(102), ref: 'TASK-2', revision: 2 },
      ],
    });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/tasks/archive`, method: 'POST', body: { tasks: ARCHIVE_ITEMS } });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:archive] restore is a POST with Idempotency-Key; the validated response returns what came back, for the "Undo" to archive it again', async () => {
    const { api, seen } = scripted(json({ restored: [{ id: id(101), ref: 'TASK-1', parentTaskId: null, revision: 5 }] }));

    const result = await restoreTasks(api, WS, [id(101)]);

    expect(result).toEqual({ ok: true, restored: [{ id: id(101), ref: 'TASK-1', revision: 5 }] });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/tasks/restore`, method: 'POST', body: { taskIds: [id(101)] } });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:archive] the archive refusals become the mock reasons; 409 for key, unknown 422 and a response outside the contract become failed with the traceId', async () => {
    const reasonOf = async (response: Response) => archiveTasks(scripted(response).api, WS, ARCHIVE_ITEMS);

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'task' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(invalid(['tasks', 0, 'taskId'], 'task_archived'))).toEqual({ ok: false, reason: 'already-archived' });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'revision' }))).toEqual({ ok: false, reason: 'conflict' });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(invalid(['tasks', 1, 'taskId'], 'duplicate_task'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(invalid(['tasks'], 'something_new'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(500, 'internal'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(json({ archived: 'nope' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:archive] the restore refusals become the mock reasons; the rest becomes failed with the traceId', async () => {
    const reasonOf = async (response: Response) => restoreTasks(scripted(response).api, WS, [id(101)]);

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'task' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(invalid(['taskIds', 0], 'not_archived'))).toEqual({ ok: false, reason: 'not-archived' });
    expect(await reasonOf(invalid(['taskIds', 0], 'parent_still_archived'))).toEqual({ ok: false, reason: 'parent-archived' });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(invalid(['taskIds'], 'something_new'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(json({ restored: 'nope' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:archive] a failure that does not come from the API becomes failed without traceId, in both directions', async () => {
    const api = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };

    expect(await archiveTasks(api, WS, ARCHIVE_ITEMS)).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await restoreTasks(api, WS, [id(101)])).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});

describe('[web-api:archived-items] the archived list', () => {
  const output = (items: unknown[], nextCursor: string | null = null, total = items.length) => ListArchivedTasksOutput.parse({ items, nextCursor, total });

  it('[web-api:archived-items] the page comes from a GET with the maximum limit, the trimmed search and the cursor; without search or cursor, only the limit', async () => {
    const page = output([{ task: summary(1), archivedAt: '2026-11-15T09:30:00.000Z', archivedByActorId: ME, subtaskCount: 0 }], 'next', 7);
    const { api, seen } = scripted(json(page), json(page), json(page));

    expect(await fetchArchivedPage(api, WS)).toEqual(page);
    await fetchArchivedPage(api, WS, { q: '  café  ', cursor: 'abc' });
    await fetchArchivedPage(api, WS, { q: '   ', cursor: null });

    expect(seen.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/archived-tasks?limit=100`,
      `/api/workspaces/${WS}/archived-tasks?q=caf%C3%A9&cursor=abc&limit=100`,
      `/api/workspaces/${WS}/archived-tasks?limit=100`,
    ]);
    expect(seen.every((call) => call.method === 'GET')).toBe(true);
  });

  it('[web-api:archived-items] fetchArchiveItems reads each task to get the revision; the one that disappeared or is already archived is left out', async () => {
    const { api, seen } = scripted(
      json(taskBody(1, { revision: 4 })),
      apiError(404, 'not_found', { resource: 'task' }),
      json(taskBody(3, { archivedAt: '2026-11-10T10:00:00.000Z' })),
      json(taskBody(4, { revision: 9 })),
    );

    const items = await fetchArchiveItems(api, WS, [id(101), id(102), id(103), id(104)]);

    expect(items).toEqual([
      { taskId: id(101), expectedRevision: 4 },
      { taskId: id(104), expectedRevision: 9 },
    ]);
    expect(seen.map((call) => call.url)).toEqual([101, 102, 103, 104].map((n) => `/api/workspaces/${WS}/tasks/${id(n)}`));
    expect(await fetchArchiveItems(scripted().api, WS, [])).toEqual([]);
  });

  it('[web-api:archived-items] a failure other than "doesn\'t exist" when reading the task is raised, instead of becoming a missing task', async () => {
    await expect(fetchArchiveItems(scripted(apiError(500, 'internal')).api, WS, [id(101)])).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
