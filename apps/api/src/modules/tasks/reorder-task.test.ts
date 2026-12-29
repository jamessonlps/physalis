import { ErrorResponse, ReorderTaskResponse, StatusId, TaskId, conflict, notFound, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, ORIGIN, TASK, TOKEN, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const BEFORE = TaskId.parse('019a0000-0000-7000-8000-000000001202');
const AFTER = TaskId.parse('019a0000-0000-7000-8000-000000001203');
const DONE = StatusId.parse('019a0000-0000-7000-8000-000000001103');
const URL_OF = (task: string = TASK.id, workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/${task}/reorder`;
const KEY = { 'Idempotency-Key': 'move-1' };
const BODY = { expectedRevision: 1, beforeTaskId: BEFORE, afterTaskId: AFTER };
const MOVED = { id: TASK.id, ref: TASK.ref, statusId: TASK.statusId, revision: 2, spawnedRef: null };

function reorder(body: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }, url = URL_OF()): [string, RequestInit] {
  return [url, jsonInit(body, headers)];
}

function create(overrides: Partial<Core> = {}) {
  const reorderTask = vi.fn<Core['reorderTask']>(() => Promise.resolve({ response: MOVED, replayed: false }));
  const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(TASK));
  return { ...createTestApp({ core: { reorderTask, getTask, ...overrides } }), reorderTask, getTask };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('POST of the task reorder', () => {
  it('passes the route id, the expected revision, the neighbors and the key to the core, and returns the core’s response, without the replay header and without rereading the task', async () => {
    const { app, reorderTask, getTask } = create();

    const response = await app.request(...reorder(BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(ReorderTaskResponse.parse(await response.json())).toEqual(MOVED);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(reorderTask).toHaveBeenCalledWith(ctx, { taskId: TASK.id, expectedRevision: 1, beforeTaskId: BEFORE, afterTaskId: AFTER }, 'move-1');
    expect(getTask).not.toHaveBeenCalled();
  });

  it('the body’s statusId reaches the core, and null in both neighbors (empty column) passes as null', async () => {
    const { app, reorderTask } = create();

    const response = await app.request(...reorder({ expectedRevision: 3, statusId: DONE, beforeTaskId: null, afterTaskId: null }));

    expect(response.status).toBe(200);
    expect(reorderTask.mock.calls[0]?.[1]).toEqual({ taskId: TASK.id, expectedRevision: 3, statusId: DONE, beforeTaskId: null, afterTaskId: null });
  });

  it('the idempotent repeat returns 200 with Idempotency-Replayed: true and the stored response', async () => {
    const { app } = create({ reorderTask: () => Promise.resolve({ response: MOVED, replayed: true }) });

    const response = await app.request(...reorder(BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(ReorderTaskResponse.parse(await response.json())).toEqual(MOVED);
  });

  it('the ref in the route (in any case) is resolved to the id by the core before reordering', async () => {
    const { app, reorderTask, getTask } = create();

    const response = await app.request(...reorder(BODY, { ...BEARER, ...KEY }, URL_OF('task-1')));

    expect(response.status).toBe(200);
    expect(getTask).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID }), 'task-1');
    expect(reorderTask.mock.calls[0]?.[1].taskId).toBe(TASK.id);
    expect(getTask.mock.invocationCallOrder[0]).toBeLessThan(reorderTask.mock.invocationCallOrder[0] ?? 0);
  });

  it('a task ref that does not exist returns 404 of task, without reordering', async () => {
    const { app, reorderTask } = create({ getTask: () => Promise.reject(new DomainFailure(notFound('task'))) });

    const response = await app.request(...reorder(BODY, { ...BEARER, ...KEY }, URL_OF('TASK-99')));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'task' });
    expect(reorderTask).not.toHaveBeenCalled();
  });

  it('the body’s taskId does not replace the route’s', async () => {
    const { app, reorderTask } = create();

    const response = await app.request(...reorder({ ...BODY, taskId: '019a0000-0000-7000-8000-00000000ffff' }));

    expect(response.status).toBe(200);
    expect(reorderTask.mock.calls[0]?.[1].taskId).toBe(TASK.id);
  });

  it.each(['revision', 'order', 'idempotency'] as const)('the core’s %s conflict comes out as 409 with details.reason and the traceId equal to X-Trace-Id', async (reason) => {
    const { app } = create({ reorderTask: () => Promise.reject(new DomainFailure(conflict(reason))) });

    const response = await app.request(...reorder(BODY));

    expect(response.status).toBe(409);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({
      code: 'conflict',
      details: { reason },
      traceId: response.headers.get('X-Trace-Id'),
    });
  });

  it('a status the core cannot find returns 404 with the resource', async () => {
    const { app } = create({ reorderTask: () => Promise.reject(new DomainFailure(notFound('status'))) });

    const response = await app.request(...reorder({ ...BODY, statusId: DONE }));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'status' });
  });

  it('requires a session and goes through the Origin check like every write: without Bearer and without Origin, or with an outside Origin, returns 403; an invalid token, 401', async () => {
    const { app, reorderTask } = create();

    const noCredential = await app.request(...reorder(BODY, KEY));
    const evil = await app.request(...reorder(BODY, { ...BEARER, ...KEY, Origin: 'http://evil.example' }));
    const invalid = await app.request(...reorder(BODY, { Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY }));
    const cookie = await app.request(...reorder(BODY, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([noCredential.status, evil.status, invalid.status, cookie.status]).toEqual([403, 403, 401, 200]);
    expect(reorderTask).toHaveBeenCalledOnce();
  });

  it('a workspace the person is not a member of returns 404 for the workspace, without calling the core', async () => {
    const { app, reorderTask, getTask } = create();

    const response = await app.request(...reorder(BODY, { ...BEARER, ...KEY }, URL_OF(TASK.id, '019a0000-0000-7000-8000-00000000ffff')));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    expect(reorderTask).not.toHaveBeenCalled();
    expect(getTask).not.toHaveBeenCalled();
  });
});

describe('[api:reorder-validation] validation of the task reorder', () => {
  it('[api:reorder-validation] without the Idempotency-Key header, or with an invalid key, returns 422 at header.idempotency-key, without calling the core', async () => {
    const { app, reorderTask } = create();

    const missing = await app.request(...reorder(BODY, BEARER));
    const tooLong = await app.request(...reorder(BODY, { ...BEARER, 'Idempotency-Key': 'k'.repeat(201) }));
    const spaces = await app.request(...reorder(BODY, { ...BEARER, 'Idempotency-Key': 'has space' }));

    expect(await issuesOf(missing)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await issuesOf(tooLong)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect((await issuesOf(spaces)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(reorderTask).not.toHaveBeenCalled();
  });

  it('[api:reorder-validation] a missing, zero, fractional, text, or above-limit revision returns 422 at body.expectedRevision, without calling the core', async () => {
    const { app, reorderTask } = create();
    const neighbours = { beforeTaskId: BEFORE, afterTaskId: AFTER };

    const missing = await issuesOf(await app.request(...reorder(neighbours)));
    const zero = await issuesOf(await app.request(...reorder({ expectedRevision: 0, ...neighbours })));
    const fractional = await issuesOf(await app.request(...reorder({ expectedRevision: 1.5, ...neighbours })));
    const text = await issuesOf(await app.request(...reorder({ expectedRevision: '1', ...neighbours })));
    const huge = await issuesOf(await app.request(...reorder({ expectedRevision: 2 ** 31, ...neighbours })));

    expect(missing).toEqual([{ path: ['body', 'expectedRevision'], code: 'invalid_type' }]);
    expect(zero).toEqual([{ path: ['body', 'expectedRevision'], code: 'too_small' }]);
    expect(fractional).toEqual([{ path: ['body', 'expectedRevision'], code: 'invalid_type' }]);
    expect(text).toEqual([{ path: ['body', 'expectedRevision'], code: 'invalid_type' }]);
    expect(huge).toEqual([{ path: ['body', 'expectedRevision'], code: 'too_big' }]);
    expect(reorderTask).not.toHaveBeenCalled();
  });

  it('[api:reorder-validation] a missing neighbor (it must be null at the ends), an invalid id, and an invalid statusId return 422 at the field, without echoing the value sent', async () => {
    const { app, reorderTask } = create();

    const noNeighbours = await issuesOf(await app.request(...reorder({ expectedRevision: 1 })));
    const response = await app.request(...reorder({ expectedRevision: 1, beforeTaskId: 'SECRET-id', afterTaskId: 7, statusId: 'not-a-uuid' }));

    expect(noNeighbours.map((issue) => issue.path.join('.')).sort()).toEqual(['body.afterTaskId', 'body.beforeTaskId']);
    const text = await response.clone().text();
    expect((await issuesOf(response)).map((issue) => issue.path.join('.')).sort()).toEqual(['body.afterTaskId', 'body.beforeTaskId', 'body.statusId']);
    expect(text).not.toContain('SECRET');
    expect(reorderTask).not.toHaveBeenCalled();
  });

  it('[api:reorder-validation] malformed JSON and an empty body return 422 at body with invalid_json', async () => {
    const { app, reorderTask } = create();
    const headers = { ...BEARER, ...KEY, 'Content-Type': 'application/json' };

    const malformed = await app.request(URL_OF(), { method: 'POST', headers, body: '{"expectedRevision": ' });
    const empty = await app.request(URL_OF(), { method: 'POST', headers });

    expect(await issuesOf(malformed)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
    expect(await issuesOf(empty)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
    expect(reorderTask).not.toHaveBeenCalled();
  });
});
