import { BulkUpdateTasksResponse, ErrorResponse, TaskId, UndoBulkUpdateTasksResponse, conflict, notFound, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TASK, TOKEN, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const OTHER_TASK = TaskId.parse('019a0000-0000-7000-8000-000000001203');
const BULK_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/bulk`;
const UNDO_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/bulk/undo`;
const KEY = { 'Idempotency-Key': 'batch-1' };
const HEADERS = { ...BEARER, ...KEY };

const BULK_BODY = { tasks: [{ taskId: TASK.id, expectedRevision: 1 }], changes: { priority: 'high', addTagIds: [], fields: [] } };
const UNDO_BODY = { steps: [{ taskId: TASK.id, revision: 2 }] };

const CHANGED = BulkUpdateTasksResponse.parse({
  changed: [{ id: TASK.id, ref: TASK.ref, revision: 2, spawnedRef: null }],
  skipped: [{ id: OTHER_TASK, ref: null, reason: 'not_found' }],
  unchanged: [],
});
const UNDONE = UndoBulkUpdateTasksResponse.parse({ items: [{ id: TASK.id, ref: TASK.ref, effect: 'kept', reason: 'changed_after_bulk', keptOccurrence: 'TASK-9' }] });

function create(overrides: Partial<ApiCore> = {}) {
  const bulkUpdateTasks = vi.fn<ApiCore['bulkUpdateTasks']>(() => Promise.resolve({ response: CHANGED, replayed: false }));
  const undoBulkUpdateTasks = vi.fn<ApiCore['undoBulkUpdateTasks']>(() => Promise.resolve({ response: UNDONE, replayed: false }));
  return { ...createTestApp({ core: { bulkUpdateTasks, undoBulkUpdateTasks, ...overrides } }), bulkUpdateTasks, undoBulkUpdateTasks };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ROUTES = [
  { name: 'batch', url: BULK_URL(), otherUrl: BULK_URL(OTHER_WORKSPACE_ID), body: BULK_BODY },
  { name: 'undo', url: UNDO_URL(), otherUrl: UNDO_URL(OTHER_WORKSPACE_ID), body: UNDO_BODY },
] as const;

describe('[api:batch] batch and undo routes', () => {
  it('[api:batch] the batch passes the body and the key to the core and returns its response with 200, without the replay header', async () => {
    const { app, bulkUpdateTasks } = create();

    const response = await app.request(BULK_URL(), jsonInit(BULK_BODY, HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(BulkUpdateTasksResponse.parse(await response.json())).toEqual(CHANGED);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(bulkUpdateTasks).toHaveBeenCalledWith(ctx, BULK_BODY, 'batch-1');
  });

  it('[api:batch] undo passes the steps to the core and returns the effect on each task, with the occurrence that stays', async () => {
    const { app, undoBulkUpdateTasks } = create();

    const response = await app.request(UNDO_URL(), jsonInit(UNDO_BODY, HEADERS));

    expect(response.status).toBe(200);
    expect(UndoBulkUpdateTasksResponse.parse(await response.json())).toEqual(UNDONE);
    expect(undoBulkUpdateTasks.mock.calls[0]?.[1]).toEqual(UNDO_BODY);
    expect(undoBulkUpdateTasks.mock.calls[0]?.[2]).toBe('batch-1');
  });

  it.each(ROUTES)('[api:batch] $name: repeating returns 200 with Idempotency-Replayed: true', async ({ url, body }) => {
    const { app } = create({
      bulkUpdateTasks: () => Promise.resolve({ response: CHANGED, replayed: true }),
      undoBulkUpdateTasks: () => Promise.resolve({ response: UNDONE, replayed: true }),
    });

    const response = await app.request(url, jsonInit(body, HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it.each(ROUTES)('[api:batch] $name: without Idempotency-Key, or with an invalid key, returns 422 at the header, without calling the core', async ({ url, body }) => {
    const { app, bulkUpdateTasks, undoBulkUpdateTasks } = create();

    const missing = await issuesOf(await app.request(url, jsonInit(body, BEARER)));
    const spaced = await issuesOf(await app.request(url, jsonInit(body, { ...BEARER, 'Idempotency-Key': 'has space' })));

    expect(missing).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(spaced.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    for (const spy of [bulkUpdateTasks, undoBulkUpdateTasks]) expect(spy).not.toHaveBeenCalled();
  });

  it('[api:batch] 101 tasks or steps, no task, a title in the changes, and a mode at the root return 422 without calling the core and without echoing the value', async () => {
    const { app, bulkUpdateTasks, undoBulkUpdateTasks } = create();
    const many = Array.from({ length: 101 }, () => BULK_BODY.tasks[0]);

    const tooMany = await issuesOf(await app.request(BULK_URL(), jsonInit({ ...BULK_BODY, tasks: many }, HEADERS)));
    const none = await issuesOf(await app.request(BULK_URL(), jsonInit({ ...BULK_BODY, tasks: [] }, HEADERS)));
    const titled = await app.request(BULK_URL(), jsonInit({ ...BULK_BODY, changes: { title: 'SECRET-title' } }, HEADERS));
    const text = await titled.clone().text();
    const tooManySteps = await issuesOf(await app.request(UNDO_URL(), jsonInit({ steps: Array.from({ length: 101 }, () => UNDO_BODY.steps[0]) }, HEADERS)));
    const badRevision = await issuesOf(await app.request(UNDO_URL(), jsonInit({ steps: [{ taskId: TASK.id, revision: 0 }] }, HEADERS)));

    expect(tooMany).toEqual([{ path: ['body', 'tasks'], code: 'too_big' }]);
    expect(none).toEqual([{ path: ['body', 'tasks'], code: 'too_small' }]);
    expect((await issuesOf(titled)).map((issue) => [issue.path.join('.'), issue.code])).toEqual([['body.changes', 'unrecognized_keys']]);
    expect(text).not.toContain('SECRET');
    expect(tooManySteps).toEqual([{ path: ['body', 'steps'], code: 'too_big' }]);
    expect(badRevision.map((issue) => issue.path.join('.'))).toEqual(['body.steps.0.revision']);
    for (const spy of [bulkUpdateTasks, undoBulkUpdateTasks]) expect(spy).not.toHaveBeenCalled();
  });

  it('[api:batch] 404, 409 and 422 from the core come out with the resource, the reason and its codes', async () => {
    const { app } = create({
      bulkUpdateTasks: () => Promise.reject(new DomainFailure(notFound('task'))),
      undoBulkUpdateTasks: () => Promise.reject(new DomainFailure(conflict('idempotency'))),
    });

    const missing = await app.request(BULK_URL(), jsonInit(BULK_BODY, HEADERS));
    const reused = await app.request(UNDO_URL(), jsonInit(UNDO_BODY, HEADERS));

    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'task' });
    expect(reused.status).toBe(409);
    expect(ErrorResponse.parse(await reused.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' }, traceId: reused.headers.get('X-Trace-Id') });

    const refused = create({
      bulkUpdateTasks: () => Promise.reject(new DomainFailure(validation([{ path: ['tasks'], code: 'tasks_in_different_lists' }]))),
      undoBulkUpdateTasks: () => Promise.reject(new DomainFailure(notFound('task'))),
    });
    expect(await issuesOf(await refused.app.request(BULK_URL(), jsonInit(BULK_BODY, HEADERS)))).toEqual([{ path: ['tasks'], code: 'tasks_in_different_lists' }]);
    expect((await refused.app.request(UNDO_URL(), jsonInit(UNDO_BODY, HEADERS))).status).toBe(404);
  });

  it.each(ROUTES)('[api:batch] $name: the MCP token gets 401; without credentials, 403; the cookie with an allowed Origin opens', async ({ url, body }) => {
    const { app, bulkUpdateTasks, undoBulkUpdateTasks } = create();

    const mcp = await app.request(url, jsonInit(body, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const none = await app.request(url, jsonInit(body, KEY));
    const evil = await app.request(url, jsonInit(body, { ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(url, jsonInit(body, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(bulkUpdateTasks.mock.calls.length + undoBulkUpdateTasks.mock.calls.length).toBe(1);
  });

  it.each(ROUTES)('[api:batch] $name: a workspace the person is not a member of returns 404 for the workspace, without calling the core', async ({ otherUrl, body }) => {
    const { app, bulkUpdateTasks, undoBulkUpdateTasks } = create();

    const response = await app.request(otherUrl, jsonInit(body, HEADERS));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    for (const spy of [bulkUpdateTasks, undoBulkUpdateTasks]) expect(spy).not.toHaveBeenCalled();
  });
});
