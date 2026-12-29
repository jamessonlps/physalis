import {
  ErrorResponse,
  FieldId,
  FieldOptionId,
  forbidden,
  notFound,
  SetTaskFieldsResponse,
  TaskFieldsOutput,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const FIELD_ID = FieldId.parse('019a0000-0000-7000-8000-000000009001');
const OTHER_FIELD_ID = FieldId.parse('019a0000-0000-7000-8000-000000009002');
const OPTION_ID = FieldOptionId.parse('019a0000-0000-7000-8000-000000009101');
const KEY = { 'Idempotency-Key': 'value-1' };

const VALUES = TaskFieldsOutput.parse({ taskId: TASK.id, fields: { [FIELD_ID]: 'Acme', [OTHER_FIELD_ID]: 12.5 } });
const SET = SetTaskFieldsResponse.parse(VALUES);

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listTaskFields = vi.fn<ApiCore['listTaskFields']>(() => Promise.resolve(VALUES));
  const setTaskFields = vi.fn<ApiCore['setTaskFields']>(() => Promise.resolve({ response: SET, replayed: false }));
  return { ...createTestApp({ core: { listTaskFields, setTaskFields, ...overrides } }), listTaskFields, setTaskFields };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
const PATCH = (taskId: string = TASK.id) => `${BASE}/tasks/${taskId}/fields`;

describe('[api:field-values] the routes of custom field values of a task', () => {
  it('[api:field-values] GET accepts the id and the ref, returns the values and passes the session context to the core', async () => {
    const { app, listTaskFields } = create();

    const byId = await app.request(...send('GET', PATCH(), undefined, BEARER));
    const byRef = await app.request(...send('GET', PATCH('TASK-1'), undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(TaskFieldsOutput.parse(await byId.json())).toEqual(VALUES);
    expect(byRef.status).toBe(200);
    expect(listTaskFields.mock.calls.map((call) => call[1])).toEqual([TASK.id, 'TASK-1']);
    expect(listTaskFields.mock.calls[0]?.[0]).toEqual(ctxOf(byId));
  });

  it('[api:field-values] PATCH validates the body, passes the changes and the key to the core and returns 200 with the values', async () => {
    const { app, setTaskFields } = create();
    const body = {
      changes: [
        { fieldId: FIELD_ID, value: 'Acme' },
        { fieldId: OTHER_FIELD_ID, value: 12.5 },
        { fieldId: OPTION_ID, value: null },
      ],
    };

    const response = await app.request(...send('PATCH', PATCH(), body));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(SetTaskFieldsResponse.parse(await response.json())).toEqual(SET);
    expect(setTaskFields).toHaveBeenCalledWith(ctxOf(response), TASK.id, body, 'value-1');
  });

  it('[api:field-values] the repeat of the PATCH returns 200 with Idempotency-Replayed: true and the same values', async () => {
    const { app } = create({ setTaskFields: () => Promise.resolve({ response: SET, replayed: true }) });

    const response = await app.request(...send('PATCH', PATCH(), { changes: [{ fieldId: FIELD_ID, value: 'Acme' }] }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(SetTaskFieldsResponse.parse(await response.json())).toEqual(SET);
  });

  it('[api:field-values] the PATCH requires the Idempotency-Key header: without it, 422 on header.idempotency-key and the core is not called', async () => {
    const { app, setTaskFields } = create();

    const response = await app.request(...send('PATCH', PATCH(), { changes: [{ fieldId: FIELD_ID, value: 1 }] }, BEARER));

    expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(setTaskFields).not.toHaveBeenCalled();
  });

  it('[api:field-values] an invalid body gives 422 at the field path: no value, a value of another type, more than 50 changes and an invalid field id', async () => {
    const { app, setTaskFields } = create();

    const noValue = await issuesOf(await app.request(...send('PATCH', PATCH(), { changes: [{ fieldId: FIELD_ID }] })));
    const boolean = await issuesOf(await app.request(...send('PATCH', PATCH(), { changes: [{ fieldId: FIELD_ID, value: true }] })));
    const many = await issuesOf(await app.request(...send('PATCH', PATCH(), { changes: Array.from({ length: 51 }, () => ({ fieldId: FIELD_ID, value: 'a' })) })));
    const badId = await issuesOf(await app.request(...send('PATCH', PATCH(), { changes: [{ fieldId: 'x', value: 'a' }] })));
    const noChanges = await issuesOf(await app.request(...send('PATCH', PATCH(), {})));
    expect(noValue.map((issue) => issue.path)).toEqual([['body', 'changes', '0', 'value']]);
    expect(boolean.map((issue) => issue.path[0])).toEqual(['body']);
    expect(many.map((issue) => issue.path)).toEqual([['body', 'changes']]);
    expect(badId.map((issue) => issue.path)).toEqual([['body', 'changes', '0', 'fieldId']]);
    expect(noChanges.map((issue) => issue.path)).toEqual([['body', 'changes']]);
    expect(setTaskFields).not.toHaveBeenCalled();
  });

  it('[api:field-values] the PATCH only accepts the task id: the ref gives 422 on path.task', async () => {
    const { app, setTaskFields } = create();

    const byRef = await issuesOf(await app.request(...send('PATCH', PATCH('TASK-1'), { changes: [{ fieldId: FIELD_ID, value: 'a' }] })));

    expect(byRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(setTaskFields).not.toHaveBeenCalled();
  });

  it('[api:field-values] the errors of the core arrive in the format of the API: 422 with the code and the index, 404 for task, 403 for agent', async () => {
    const cases: { error: DomainFailure; issues?: ValidationIssue[]; status: number }[] = [
      { error: new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }])), issues: [{ path: ['taskId'], code: 'task_archived' }], status: 422 },
      { error: new DomainFailure(validation([{ path: ['changes'], code: 'empty_changes' }])), issues: [{ path: ['changes'], code: 'empty_changes' }], status: 422 },
      { error: new DomainFailure(validation([{ path: ['changes', 0, 'fieldId'], code: 'unknown_field' }])), issues: [{ path: ['changes', 0, 'fieldId'], code: 'unknown_field' }], status: 422 },
      { error: new DomainFailure(validation([{ path: ['changes', 1, 'fieldId'], code: 'field_not_active' }])), issues: [{ path: ['changes', 1, 'fieldId'], code: 'field_not_active' }], status: 422 },
      { error: new DomainFailure(validation([{ path: ['changes', 1, 'fieldId'], code: 'duplicate_field' }])), issues: [{ path: ['changes', 1, 'fieldId'], code: 'duplicate_field' }], status: 422 },
      { error: new DomainFailure(validation([{ path: ['changes', 0, 'value'], code: 'invalid_value' }])), issues: [{ path: ['changes', 0, 'value'], code: 'invalid_value' }], status: 422 },
      { error: new DomainFailure(validation([{ path: ['changes', 0, 'value'], code: 'unknown_option' }])), issues: [{ path: ['changes', 0, 'value'], code: 'unknown_option' }], status: 422 },
      { error: new DomainFailure(notFound('task')), status: 404 },
      { error: new DomainFailure(forbidden()), status: 403 },
    ];

    for (const { error, issues, status } of cases) {
      const { app } = create({ setTaskFields: () => Promise.reject(error) });
      const response = await app.request(...send('PATCH', PATCH(), { changes: [{ fieldId: FIELD_ID, value: 'a' }] }));
      if (issues === undefined) expect(response.status).toBe(status);
      else expect(await issuesOf(response)).toEqual(issues);
      if (status === 404) expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'task' });
    }
    const { app } = create({ listTaskFields: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const missing = await app.request(...send('GET', PATCH(), undefined, BEARER));
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'task' });
  });

  it('[api:field-values] without a session both routes give 401', async () => {
    const { app } = create();

    for (const method of ['GET', 'PATCH']) {
      expect((await app.request(PATCH(), { method, headers: { Origin: ORIGIN } })).status, method).toBe(401);
    }
  });
});
