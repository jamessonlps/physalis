import {
  ErrorResponse,
  forbidden,
  notFound,
  ReorderTaskResponse,
  SetTaskRecurrenceResponse,
  TaskOutput,
  TaskRecurrenceOutput,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const KEY = { 'Idempotency-Key': 'rule-1' };
const RULE = { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' } as const;
const READ = TaskRecurrenceOutput.parse({ taskId: TASK.id, recurrence: RULE });
const SET = SetTaskRecurrenceResponse.parse(READ);

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const getTaskRecurrence = vi.fn<ApiCore['getTaskRecurrence']>(() => Promise.resolve(READ));
  const setTaskRecurrence = vi.fn<ApiCore['setTaskRecurrence']>(() => Promise.resolve({ response: SET, replayed: false }));
  return { ...createTestApp({ core: { getTaskRecurrence, setTaskRecurrence, ...overrides } }), getTaskRecurrence, setTaskRecurrence };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
const URL_OF = (task: string = TASK.id) => `${BASE}/tasks/${task}/recurrence`;

describe('[api:recurrence] the routes of the repeat rule', () => {
  it('[api:recurrence] GET accepts the id and the ref, returns the rule, and passes the session context to the core', async () => {
    const { app, getTaskRecurrence } = create();

    const byId = await app.request(...send('GET', URL_OF(), undefined, BEARER));
    const byRef = await app.request(...send('GET', URL_OF('TASK-1'), undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(TaskRecurrenceOutput.parse(await byId.json())).toEqual(READ);
    expect(byRef.status).toBe(200);
    expect(getTaskRecurrence.mock.calls.map((call) => call[1])).toEqual([TASK.id, 'TASK-1']);
    expect(getTaskRecurrence.mock.calls[0]?.[0]).toEqual(ctxOf(byId));
  });

  it('[api:recurrence] PUT validates the body, passes the rule and the key to the core, and returns 200; the repeat carries Idempotency-Replayed', async () => {
    const { app, setTaskRecurrence } = create();

    const response = await app.request(...send('PUT', URL_OF(), { recurrence: RULE }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(SetTaskRecurrenceResponse.parse(await response.json())).toEqual(SET);
    expect(setTaskRecurrence).toHaveBeenCalledWith(ctxOf(response), TASK.id, { recurrence: RULE }, 'rule-1');

    const replay = create({ setTaskRecurrence: () => Promise.resolve({ response: { taskId: TASK.id, recurrence: null }, replayed: true }) });
    const replayed = await replay.app.request(...send('PUT', URL_OF(), { recurrence: null }));
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await replayed.json()).toEqual({ taskId: TASK.id, recurrence: null });
  });

  it('[api:recurrence] PUT requires the key, only accepts the id, and refuses the invalid rule at the field path, without calling the core', async () => {
    const { app, setTaskRecurrence } = create();

    const noKey = await issuesOf(await app.request(...send('PUT', URL_OF(), { recurrence: RULE }, BEARER)));
    const byRef = await issuesOf(await app.request(...send('PUT', URL_OF('TASK-1'), { recurrence: RULE })));
    const noDays = await issuesOf(await app.request(...send('PUT', URL_OF(), { recurrence: { rule: { kind: 'weekly', weekdays: [] }, from: 'due' } })));
    const interval = await issuesOf(await app.request(...send('PUT', URL_OF(), { recurrence: { rule: { kind: 'every_n_days', interval: 366 }, from: 'closed' } })));
    const from = await issuesOf(await app.request(...send('PUT', URL_OF(), { recurrence: { rule: { kind: 'daily' }, from: 'start' } })));
    const missing = await issuesOf(await app.request(...send('PUT', URL_OF(), {})));

    expect(noKey).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(byRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(noDays.map((issue) => issue.path)).toEqual([['body', 'recurrence', 'rule', 'weekdays']]);
    expect(interval.map((issue) => issue.path)).toEqual([['body', 'recurrence', 'rule', 'interval']]);
    expect(from.map((issue) => issue.path)).toEqual([['body', 'recurrence', 'from']]);
    expect(missing.map((issue) => issue.path)).toEqual([['body', 'recurrence']]);
    expect(setTaskRecurrence).not.toHaveBeenCalled();
  });

  it('[api:recurrence] the core’s errors arrive in the API format: task_archived as 422, task as 404, agent as 403', async () => {
    const cases: { error: DomainFailure; issues?: ValidationIssue[]; status: number }[] = [
      { error: new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }])), issues: [{ path: ['taskId'], code: 'task_archived' }], status: 422 },
      { error: new DomainFailure(notFound('task')), status: 404 },
      { error: new DomainFailure(forbidden()), status: 403 },
    ];
    for (const { error, issues, status } of cases) {
      const { app } = create({ setTaskRecurrence: () => Promise.reject(error) });
      const response = await app.request(...send('PUT', URL_OF(), { recurrence: RULE }));
      if (issues === undefined) expect(response.status).toBe(status);
      else expect(await issuesOf(response)).toEqual(issues);
      if (status === 404) expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'task' });
    }
    const { app } = create({ getTaskRecurrence: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const missing = await app.request(...send('GET', URL_OF(), undefined, BEARER));
    expect(missing.status).toBe(404);
  });

  it('[api:recurrence] without a session the two routes return 401', async () => {
    const { app } = create();
    for (const method of ['GET', 'PUT']) {
      expect((await app.request(URL_OF(), { method, headers: { Origin: ORIGIN } })).status, method).toBe(401);
    }
  });

  it('[api:recurrence] the task PATCH returns the task read back and the core’s spawnedRef, also on repetition', async () => {
    for (const [spawnedRef, replayed] of [['TASK-8', false], [null, true]] as const) {
      const updateTaskAndRead = vi.fn<ApiCore['updateTaskAndRead']>(() => Promise.resolve({ task: { ...TASK, revision: 2 }, spawnedRef, replayed }));
      const { app } = createTestApp({ core: { updateTaskAndRead } });

      const response = await app.request(...send('PATCH', `${BASE}/tasks/${TASK.id}`, { expectedRevision: 1, changes: { statusId: TASK.statusId } }));

      expect(response.status).toBe(200);
      expect(response.headers.get('Idempotency-Replayed')).toBe(replayed ? 'true' : null);
      expect(TaskOutput.extend({ spawnedRef: z.string().nullable() }).parse(await response.json())).toEqual({ ...TASK, revision: 2, spawnedRef });
    }
  });

  it('[api:recurrence] the reorder returns the core’s spawnedRef', async () => {
    const moved = { id: TASK.id, ref: TASK.ref, statusId: TASK.statusId, revision: 2, spawnedRef: 'TASK-8' } as const;
    const reorderTask = vi.fn<ApiCore['reorderTask']>(() => Promise.resolve({ response: ReorderTaskResponse.parse(moved), replayed: false }));
    const { app } = createTestApp({ core: { reorderTask } });

    const response = await app.request(
      ...send('POST', `${BASE}/tasks/${TASK.id}/reorder`, { expectedRevision: 1, statusId: TASK.statusId, beforeTaskId: null, afterTaskId: null }),
    );

    expect(response.status).toBe(200);
    expect(ReorderTaskResponse.parse(await response.json())).toEqual(moved);
  });
});
