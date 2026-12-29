import { ErrorResponse, TaskOutput, conflict, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, ORIGIN, TASK, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const URL_OF = (task: string = TASK.id) => `/workspaces/${WORKSPACE_ID}/tasks/${task}`;
const KEY = { 'Idempotency-Key': 'edit-1' };
const BODY = { expectedRevision: 1, changes: { title: '  Brand new title  ', priority: null } };

function patch(body: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }, url = URL_OF()): [string, RequestInit] {
  return [url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }];
}

function create(overrides: Partial<ApiCore> = {}) {
  const updated = { ...TASK, title: 'Brand new title', revision: 2 };
  const updateTaskAndRead = vi.fn<ApiCore['updateTaskAndRead']>(() => Promise.resolve({ task: updated, spawnedRef: null, replayed: false }));
  const updateTask = vi.fn<ApiCore['updateTask']>();
  const getTask = vi.fn<ApiCore['getTask']>(() => Promise.resolve(updated));
  return { ...createTestApp({ core: { updateTaskAndRead, updateTask, getTask, ...overrides } }), updateTaskAndRead, updateTask, getTask, updated };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('PATCH of the task', () => {
  it('passes the route id, the expected revision, the changes and the key to the core, and returns the task read back after the write, without the replay header', async () => {
    const { app, updateTaskAndRead, updateTask, getTask, updated } = create();

    const response = await app.request(...patch(BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(TaskOutput.parse(await response.json())).toEqual(updated);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(updateTaskAndRead).toHaveBeenCalledWith(ctx, { taskId: TASK.id, expectedRevision: 1, changes: { title: 'Brand new title', priority: null } }, 'edit-1');
    expect(getTask).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('the idempotent repeat returns 200 with Idempotency-Replayed: true and the task read back now', async () => {
    const { app, updateTaskAndRead, getTask, updated } = create();
    updateTaskAndRead.mockResolvedValue({ task: updated, spawnedRef: null, replayed: true });

    const response = await app.request(...patch(BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskOutput.parse(await response.json())).toEqual(updated);
    expect(updateTaskAndRead).toHaveBeenCalledOnce();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('the core’s revision conflict comes out as 409 with details.reason revision and the traceId equal to X-Trace-Id, and the task is not even read', async () => {
    const { app, getTask } = create({ updateTaskAndRead: () => Promise.reject(new DomainFailure(conflict('revision'))) });

    const response = await app.request(...patch(BODY));

    expect(response.status).toBe(409);
    const { error } = ErrorResponse.parse(await response.json());
    expect(error).toMatchObject({ code: 'conflict', details: { reason: 'revision' }, traceId: response.headers.get('X-Trace-Id') });
    expect(getTask).not.toHaveBeenCalled();
  });

  it('the core’s idempotency conflict comes out as 409 with details.reason idempotency', async () => {
    const { app } = create({ updateTaskAndRead: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });

    const response = await app.request(...patch(BODY));

    expect(response.status).toBe(409);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ reason: 'idempotency' });
  });

  it('requires a session and goes through the Origin check like every write: without Bearer and without Origin, or with an outside Origin, returns 403; an invalid token, 401', async () => {
    const { app, updateTaskAndRead } = create();

    const noCredential = await app.request(...patch(BODY, KEY));
    const evil = await app.request(...patch(BODY, { ...BEARER, ...KEY, Origin: 'http://evil.example' }));
    const invalid = await app.request(...patch(BODY, { Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY }));
    const cookie = await app.request(...patch(BODY, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([noCredential.status, evil.status, invalid.status, cookie.status]).toEqual([403, 403, 401, 200]);
    expect(updateTaskAndRead).toHaveBeenCalledOnce();
  });

  it('a workspace the person is not a member of returns 404 without calling the core', async () => {
    const { app, updateTaskAndRead } = create();

    const response = await app.request(...patch(BODY, { ...BEARER, ...KEY }, `/workspaces/019a0000-0000-7000-8000-00000000ffff/tasks/${TASK.id}`));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    expect(updateTaskAndRead).not.toHaveBeenCalled();
  });
});

describe('[api:patch-validation] validation of the task PATCH', () => {
  it('[api:patch-validation] without the Idempotency-Key header, or with an invalid key, returns 422 at header.idempotency-key, without calling the core', async () => {
    const { app, updateTaskAndRead } = create();

    const missing = await app.request(...patch(BODY, BEARER));
    const tooLong = await app.request(...patch(BODY, { ...BEARER, 'Idempotency-Key': 'k'.repeat(201) }));
    const spaces = await app.request(...patch(BODY, { ...BEARER, 'Idempotency-Key': 'has space' }));

    expect(await issuesOf(missing)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await issuesOf(tooLong)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect((await issuesOf(spaces)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(updateTaskAndRead).not.toHaveBeenCalled();
  });

  it('[api:patch-validation] an invalid body lists the path of each field: missing, zero, fractional or text revision, and changes that are not an object', async () => {
    const { app, updateTaskAndRead } = create();

    const noRevision = await issuesOf(await app.request(...patch({ changes: { title: 'x' } })));
    const zero = await issuesOf(await app.request(...patch({ expectedRevision: 0, changes: { title: 'x' } })));
    const fractional = await issuesOf(await app.request(...patch({ expectedRevision: 1.5, changes: { title: 'x' } })));
    const text = await issuesOf(await app.request(...patch({ expectedRevision: '1', changes: { title: 'x' } })));
    const noChanges = await issuesOf(await app.request(...patch({ expectedRevision: 1 })));
    const notObject = await issuesOf(await app.request(...patch({ expectedRevision: 1, changes: 'title' })));

    expect(noRevision).toEqual([{ path: ['body', 'expectedRevision'], code: 'invalid_type' }]);
    expect(zero).toEqual([{ path: ['body', 'expectedRevision'], code: 'too_small' }]);
    expect(fractional).toEqual([{ path: ['body', 'expectedRevision'], code: 'invalid_type' }]);
    expect(text).toEqual([{ path: ['body', 'expectedRevision'], code: 'invalid_type' }]);
    expect(noChanges).toEqual([{ path: ['body', 'changes'], code: 'invalid_type' }]);
    expect(notObject).toEqual([{ path: ['body', 'changes'], code: 'invalid_type' }]);
    expect(updateTaskAndRead).not.toHaveBeenCalled();
  });

  it('[api:patch-validation] invalid values inside changes return 422 at the field, without echoing the value sent', async () => {
    const { app, updateTaskAndRead } = create();

    const response = await app.request(
      ...patch({ expectedRevision: 1, changes: { title: '   ', priority: 'SECRET-low', statusId: 'not-a-uuid', dueDate: '2026-02-30', estimateMinutes: -5 } }),
    );

    const text = await response.clone().text();
    const issues = await issuesOf(response);
    expect(issues.map((issue) => issue.path.join('.')).sort()).toEqual([
      'body.changes.dueDate',
      'body.changes.estimateMinutes',
      'body.changes.priority',
      'body.changes.statusId',
      'body.changes.title',
    ]);
    expect(text).not.toContain('SECRET');
    expect(updateTaskAndRead).not.toHaveBeenCalled();
  });

  it.each(['listId', 'parentTaskId', 'archivedAt', 'revision', 'position', 'workspaceId', 'authorActorId'])(
    '[api:patch-validation] a field outside the list (%s) returns 422 with unrecognized_keys at body.changes, and nothing is written',
    async (field) => {
      const { app, updateTaskAndRead } = create();

      const response = await app.request(...patch({ expectedRevision: 1, changes: { title: 'x', [field]: TASK.listId } }));

      expect(await issuesOf(response)).toEqual([{ path: ['body', 'changes'], code: 'unrecognized_keys' }]);
      expect(updateTaskAndRead).not.toHaveBeenCalled();
    },
  );

  it('[api:patch-validation] the ref in the route returns 422 at path.task, and the body’s taskId does not replace the route’s', async () => {
    const { app, updateTaskAndRead } = create();

    const byRef = await app.request(...patch(BODY, { ...BEARER, ...KEY }, URL_OF('TASK-1')));
    const withBodyId = await app.request(...patch({ ...BODY, taskId: '019a0000-0000-7000-8000-00000000ffff' }));

    expect(await issuesOf(byRef)).toEqual([{ path: ['path', 'task'], code: 'invalid_format' }]);
    expect(withBodyId.status).toBe(200);
    expect(updateTaskAndRead).toHaveBeenCalledOnce();
    expect(updateTaskAndRead.mock.calls[0]?.[1].taskId).toBe(TASK.id);
  });

  it('[api:patch-validation] malformed JSON and an empty body return 422 at body with invalid_json', async () => {
    const { app } = create();
    const headers = { ...BEARER, ...KEY, 'Content-Type': 'application/json' };

    const malformed = await app.request(URL_OF(), { method: 'PATCH', headers, body: '{"expectedRevision": ' });
    const empty = await app.request(URL_OF(), { method: 'PATCH', headers });

    expect(await issuesOf(malformed)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
    expect(await issuesOf(empty)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
  });
});
