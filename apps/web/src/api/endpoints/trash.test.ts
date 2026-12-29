import { it, expect, describe } from 'vitest';
import { ListTrashOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { deleteTask, restoreFromTrash, purgeFromTrash, fetchTrashPage } from './trash';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST = id(10);
const DONE = id(21);
const ME = id(30);
const TASK = id(101);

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

function trashed(n: number, overrides: Record<string, unknown> = {}, taskOverrides: Record<string, unknown> = {}) {
  return {
    kind: 'task',
    task: summary(n, taskOverrides),
    deletedAt: '2026-11-15T09:30:00.000Z',
    deletedByActorId: ME,
    purgeAt: '2026-12-15T09:30:00.000Z',
    daysLeft: 24,
    origin: { listId: LIST, listName: 'Renovation', folderName: 'Construction', spaceName: 'Home', available: true },
    subtaskCount: 0,
    ...overrides,
  };
}

const output = (items: unknown[], nextCursor: string | null = null, total = items.length) => ListTrashOutput.parse({ items, nextCursor, total });

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: unknown;
  signal: AbortSignal | null | undefined;
}

function scripted(...responses: (Response | Error)[]) {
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
        signal: init?.signal,
      });
      const next = responses.shift();
      if (next instanceof Error) return Promise.reject(next);
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);
const invalid = (path: unknown[], code: string) => apiError(422, 'validation', { issues: [{ path, code }] });

const DELETED = { deletedAt: '2026-11-21T12:00:00.000Z', deleted: [{ id: TASK, ref: 'TASK-1', parentTaskId: null, revision: 4 }, { id: id(102), ref: 'TASK-2', parentTaskId: TASK, revision: 2 }] };

describe('[web-api:trash-client] the four trash routes', () => {
  it('[web-api:trash-client] deleting is a DELETE with no body, with the revision in the query and the Idempotency-Key; the response carries everything that went to the trash', async () => {
    const { api, seen } = scripted(json(DELETED));

    const result = await deleteTask(api, WS, TASK, 3);

    expect(result).toEqual({
      ok: true,
      deletedAt: '2026-11-21T12:00:00.000Z',
      deleted: [
        { id: TASK, ref: 'TASK-1', revision: 4 },
        { id: id(102), ref: 'TASK-2', revision: 2 },
      ],
    });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/tasks/${TASK}?expectedRevision=3`, method: 'DELETE', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:trash-client] restoring is a POST with the Idempotency-Key; the response carries the task and the subtasks that came back, with the new revision', async () => {
    const { api, seen } = scripted(json({ restored: [{ id: TASK, ref: 'TASK-1', parentTaskId: null, revision: 5 }, { id: id(102), ref: 'TASK-2', parentTaskId: TASK, revision: 3 }] }));

    const result = await restoreFromTrash(api, WS, TASK);

    expect(result).toEqual({
      ok: true,
      restored: [
        { id: TASK, ref: 'TASK-1', revision: 5 },
        { id: id(102), ref: 'TASK-2', revision: 3 },
      ],
    });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/tasks/${TASK}/restore-from-trash`, method: 'POST', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:trash-client] deleting permanently is a DELETE on /trash/{id} with the Idempotency-Key; the response carries the deleted refs', async () => {
    const { api, seen } = scripted(json({ purged: [{ id: TASK, ref: 'TASK-1' }, { id: id(102), ref: 'TASK-2' }] }));

    const result = await purgeFromTrash(api, WS, TASK);

    expect(result).toEqual({ ok: true, purged: [{ id: TASK, ref: 'TASK-1' }, { id: id(102), ref: 'TASK-2' }] });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/trash/${TASK}`, method: 'DELETE', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:trash-client] the page is a GET with the maximum limit; with a cursor it carries the cursor, and the cancellation signal goes along in the request', async () => {
    const page = output([trashed(1)], 'next', 7);
    const { api, seen } = scripted(json(page), json(page));
    const controller = new AbortController();

    expect(await fetchTrashPage(api, WS)).toEqual(page);
    await fetchTrashPage(api, WS, { cursor: 'abc' }, controller.signal);

    expect(seen.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/trash?limit=100`],
      ['GET', `/api/workspaces/${WS}/trash?cursor=abc&limit=100`],
    ]);
    expect(seen[1]?.signal).toBeDefined();
  });

  it('[web-api:trash-client] the delete refusals become the mock reasons; 409 for key, 422 and a response outside the contract become failed with the traceId', async () => {
    const reasonOf = async (response: Response) => deleteTask(scripted(response).api, WS, TASK, 3);

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'task' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'revision' }))).toEqual({ ok: false, reason: 'conflict' });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(invalid(['query', 'expectedRevision'], 'invalid_type'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(500, 'internal'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(json({ deleted: 'no' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:trash-client] the restore refusals: not in the trash, the source list disappeared and the parent still there become reasons; the rest becomes failed with the traceId', async () => {
    const reasonOf = async (response: Response) => restoreFromTrash(scripted(response).api, WS, TASK);

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'task' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(invalid(['taskId'], 'not_in_trash'))).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(await reasonOf(invalid(['taskId'], 'list_gone'))).toEqual({ ok: false, reason: 'list-gone' });
    expect(await reasonOf(invalid(['taskId'], 'parent_in_trash'))).toEqual({ ok: false, reason: 'parent-in-trash' });
    expect(await reasonOf(invalid(['taskId'], 'something_new'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(json({ restored: 'no' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:trash-client] the permanent delete refusals: not in the trash and does not exist become reasons; the rest becomes failed with the traceId', async () => {
    const reasonOf = async (response: Response) => purgeFromTrash(scripted(response).api, WS, TASK);

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'task' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(invalid(['taskId'], 'not_in_trash'))).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(await reasonOf(invalid(['taskId'], 'list_gone'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(json({ purged: 'no' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:trash-client] 401 and network errors reach the error handler raw (routeWriteError) and become failed; a failure that does not come from the API becomes failed without traceId', async () => {
    const seen: unknown[] = [];
    const onError = (error: unknown) => {
      seen.push(error);
    };

    expect(await deleteTask(scripted(apiError(401, 'unauthenticated')).api, WS, TASK, 3, onError)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await restoreFromTrash(scripted(new Error('no network')).api, WS, TASK, onError)).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await purgeFromTrash(scripted(apiError(503, 'unavailable')).api, WS, TASK, onError)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(seen.map((error) => (isApiError(error) ? error.kind : error))).toEqual(['unauthenticated', 'unavailable', 'unavailable']);

    const broken = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };
    expect(await deleteTask(broken, WS, TASK, 3)).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await restoreFromTrash(broken, WS, TASK)).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await purgeFromTrash(broken, WS, TASK)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});
