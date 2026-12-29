import {
  ArchiveTasksResponse,
  ErrorResponse,
  ListArchivedTasksOutput,
  RestoreTasksResponse,
  conflict,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, SUMMARY, TASK, TOKEN, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const ARCHIVE_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/archive`;
const RESTORE_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/restore`;
const LIST_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/archived-tasks`;
const KEY = { 'Idempotency-Key': 'archive-1' };
const HEADERS = { ...BEARER, ...KEY };

const ARCHIVE_BODY = { tasks: [{ taskId: TASK.id, expectedRevision: 1 }] };
const RESTORE_BODY = { taskIds: [TASK.id] };

const ARCHIVED = ArchiveTasksResponse.parse({ archived: [{ id: TASK.id, ref: TASK.ref, parentTaskId: null, revision: 2 }] });
const RESTORED = RestoreTasksResponse.parse({ restored: [{ id: TASK.id, ref: TASK.ref, parentTaskId: null, revision: 3 }] });
const PAGE = ListArchivedTasksOutput.parse({
  items: [{ task: SUMMARY, archivedAt: '2026-11-16T10:00:00.000Z', archivedByActorId: ACTOR_ID, subtaskCount: 1 }],
  nextCursor: null,
  total: 1,
});

function create(overrides: Partial<ApiCore> = {}) {
  const archiveTasks = vi.fn<ApiCore['archiveTasks']>(() => Promise.resolve({ response: ARCHIVED, replayed: false }));
  const restoreTasks = vi.fn<ApiCore['restoreTasks']>(() => Promise.resolve({ response: RESTORED, replayed: false }));
  const listArchivedTasks = vi.fn<ApiCore['listArchivedTasks']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { archiveTasks, restoreTasks, listArchivedTasks, ...overrides } }), archiveTasks, restoreTasks, listArchivedTasks };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const WRITES = [
  { name: 'archive', url: ARCHIVE_URL(), body: ARCHIVE_BODY },
  { name: 'restore', url: RESTORE_URL(), body: RESTORE_BODY },
] as const;

describe('[api:archive-routes] routes to archive, restore and list archived tasks', () => {
  it('[api:archive-routes] archive and restore pass the body and the key to the core and return its response with 200, without the replay header', async () => {
    const { app, archiveTasks, restoreTasks } = create();

    const archived = await app.request(ARCHIVE_URL(), jsonInit(ARCHIVE_BODY, HEADERS));
    const restored = await app.request(RESTORE_URL(), jsonInit(RESTORE_BODY, HEADERS));

    expect([archived.status, restored.status]).toEqual([200, 200]);
    expect([archived.headers.get('Idempotency-Replayed'), restored.headers.get('Idempotency-Replayed')]).toEqual([null, null]);
    expect(ArchiveTasksResponse.parse(await archived.json())).toEqual(ARCHIVED);
    expect(RestoreTasksResponse.parse(await restored.json())).toEqual(RESTORED);
    expect(archiveTasks).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: archived.headers.get('X-Trace-Id') }, ARCHIVE_BODY, 'archive-1');
    expect(restoreTasks).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: restored.headers.get('X-Trace-Id') }, RESTORE_BODY, 'archive-1');
  });

  it.each(WRITES)('[api:archive-routes] $name: repeating returns 200 with Idempotency-Replayed: true', async ({ url, body }) => {
    const { app } = create({
      archiveTasks: () => Promise.resolve({ response: ARCHIVED, replayed: true }),
      restoreTasks: () => Promise.resolve({ response: RESTORED, replayed: true }),
    });

    const response = await app.request(url, jsonInit(body, HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it.each(WRITES)('[api:archive-routes] $name: without Idempotency-Key, or with an invalid key, returns 422 at the header, without calling the core', async ({ url, body }) => {
    const { app, archiveTasks, restoreTasks } = create();

    const missing = await issuesOf(await app.request(url, jsonInit(body, BEARER)));
    const spaced = await issuesOf(await app.request(url, jsonInit(body, { ...BEARER, 'Idempotency-Key': 'has space' })));

    expect(missing).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(spaced.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(archiveTasks).not.toHaveBeenCalled();
    expect(restoreTasks).not.toHaveBeenCalled();
  });

  it('[api:archive-routes] invalid bodies return 422 at the field, without calling the core and without echoing the value', async () => {
    const { app, archiveTasks, restoreTasks } = create();

    const noTasks = await issuesOf(await app.request(ARCHIVE_URL(), jsonInit({ tasks: [] }, HEADERS)));
    const noRevision = await issuesOf(await app.request(ARCHIVE_URL(), jsonInit({ tasks: [{ taskId: TASK.id }] }, HEADERS)));
    const badId = await app.request(RESTORE_URL(), jsonInit({ taskIds: ['SECRET-id'] }, HEADERS));
    const text = await badId.clone().text();
    const tooMany = await issuesOf(await app.request(RESTORE_URL(), jsonInit({ taskIds: Array.from({ length: 101 }, () => TASK.id) }, HEADERS)));
    const malformed = await app.request(ARCHIVE_URL(), { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: '{"tasks": ' });

    expect(noTasks).toEqual([{ path: ['body', 'tasks'], code: 'too_small' }]);
    expect(noRevision).toEqual([{ path: ['body', 'tasks', '0', 'expectedRevision'], code: 'invalid_type' }]);
    expect((await issuesOf(badId)).map((issue) => issue.path.join('.'))).toEqual(['body.taskIds.0']);
    expect(text).not.toContain('SECRET');
    expect(tooMany).toEqual([{ path: ['body', 'taskIds'], code: 'too_big' }]);
    expect(await issuesOf(malformed)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
    expect(archiveTasks).not.toHaveBeenCalled();
    expect(restoreTasks).not.toHaveBeenCalled();
  });

  it('[api:archive-routes] 404, 409 and 422 from the core come out with the resource, the reason and its codes', async () => {
    const { app } = create({
      archiveTasks: () => Promise.reject(new DomainFailure(conflict('revision'))),
      restoreTasks: () => Promise.reject(new DomainFailure(notFound('task'))),
    });

    const stale = await app.request(ARCHIVE_URL(), jsonInit(ARCHIVE_BODY, HEADERS));
    const missing = await app.request(RESTORE_URL(), jsonInit(RESTORE_BODY, HEADERS));

    expect(stale.status).toBe(409);
    expect(ErrorResponse.parse(await stale.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'revision' }, traceId: stale.headers.get('X-Trace-Id') });
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'task' });

    const reused = create({ restoreTasks: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });
    const conflicted = await reused.app.request(RESTORE_URL(), jsonInit(RESTORE_BODY, HEADERS));
    expect(conflicted.status).toBe(409);
    expect(ErrorResponse.parse(await conflicted.json()).error.details).toEqual({ reason: 'idempotency' });

    const refused = create({
      archiveTasks: () => Promise.reject(new DomainFailure(validation([{ path: ['tasks', 0, 'taskId'], code: 'task_archived' }]))),
      restoreTasks: () => Promise.reject(new DomainFailure(validation([{ path: ['taskIds', 0], code: 'parent_still_archived' }]))),
    });
    expect(await issuesOf(await refused.app.request(ARCHIVE_URL(), jsonInit(ARCHIVE_BODY, HEADERS)))).toEqual([{ path: ['tasks', 0, 'taskId'], code: 'task_archived' }]);
    expect(await issuesOf(await refused.app.request(RESTORE_URL(), jsonInit(RESTORE_BODY, HEADERS)))).toEqual([{ path: ['taskIds', 0], code: 'parent_still_archived' }]);
  });

  it.each(WRITES)('[api:archive-routes] $name: the MCP token gets 401; without credentials, 403; the cookie with an allowed Origin opens', async ({ url, body }) => {
    const { app, archiveTasks, restoreTasks } = create();

    const mcp = await app.request(url, jsonInit(body, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const none = await app.request(url, jsonInit(body, KEY));
    const evil = await app.request(url, jsonInit(body, { ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(url, jsonInit(body, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(archiveTasks.mock.calls.length + restoreTasks.mock.calls.length).toBe(1);
  });

  it.each(WRITES)('[api:archive-routes] $name: a workspace the person is not a member of returns 404 for the workspace, without calling the core', async ({ name, body }) => {
    const { app, archiveTasks, restoreTasks } = create();

    const response = await app.request(name === 'archive' ? ARCHIVE_URL(OTHER_WORKSPACE_ID) : RESTORE_URL(OTHER_WORKSPACE_ID), jsonInit(body, HEADERS));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    expect(archiveTasks).not.toHaveBeenCalled();
    expect(restoreTasks).not.toHaveBeenCalled();
  });

  it('[api:archive-routes] the list passes q, cursor and limit to the core; without them, the input is empty', async () => {
    const { app, listArchivedTasks } = create();

    const plain = await app.request(LIST_URL(), { headers: BEARER });
    const filtered = await app.request(`${LIST_URL()}?q=${encodeURIComponent('  report  ')}&cursor=abc&limit=10`, { headers: BEARER });

    expect([plain.status, filtered.status]).toEqual([200, 200]);
    expect(ListArchivedTasksOutput.parse(await plain.json())).toEqual(PAGE);
    expect(listArchivedTasks.mock.calls.map((call) => call[1])).toEqual([{}, { q: 'report', cursor: 'abc', limit: 10 }]);
    expect(listArchivedTasks.mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: plain.headers.get('X-Trace-Id') });
  });

  it.each([
    ['limit=0', ['query', 'limit'], 'too_small'],
    ['limit=101', ['query', 'limit'], 'too_big'],
    ['limit=many', ['query', 'limit'], 'invalid_type'],
    ['cursor=', ['query', 'cursor'], 'too_small'],
    [`cursor=${'c'.repeat(1001)}`, ['query', 'cursor'], 'too_big'],
    [`q=${'q'.repeat(201)}`, ['query', 'q'], 'too_big'],
  ])('[api:archive-routes] the query %s returns 422 pointing at the field, without calling the core', async (query, path, code) => {
    const { app, listArchivedTasks } = create();

    expect(await issuesOf(await app.request(`${LIST_URL()}?${query}`, { headers: BEARER }))).toEqual([{ path, code }]);
    expect(listArchivedTasks).not.toHaveBeenCalled();
  });

  it('[api:archive-routes] the list: a core error comes out as it arrived; the MCP token and the lack of credentials return 401; another workspace returns 404', async () => {
    const refuse = vi.fn<ApiCore['listArchivedTasks']>(() => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]))));
    const { app } = create({ listArchivedTasks: refuse });

    expect(await issuesOf(await app.request(`${LIST_URL()}?cursor=abc`, { headers: BEARER }))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    const mcp = await app.request(LIST_URL(), { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const none = await app.request(LIST_URL());
    const other = await app.request(LIST_URL(OTHER_WORKSPACE_ID), { headers: BEARER });

    expect([mcp.status, none.status, other.status]).toEqual([401, 401, 404]);
    expect(ErrorResponse.parse(await other.json()).error.details).toEqual({ resource: 'workspace' });
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});
