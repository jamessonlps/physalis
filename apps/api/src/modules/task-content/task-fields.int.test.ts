import { ErrorResponse, FieldDef, ListTaskActivityOutput, ListTasksOutput, SetTaskFieldsResponse, TaskFieldsOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function createField(key: string, body: Record<string, unknown>): Promise<FieldDef> {
  const response = await api.post(`${base()}/fields`, key, body);
  expect(response.status).toBe(201);
  return FieldDef.parse(await response.json());
}

describe('[api:field-values-end-to-end] custom field values over HTTP, against the real core', () => {
  it('[api:field-values-end-to-end] writes each type, reads by id and by ref, sees fields in the task list, repeats with the key and clears', async () => {
    const [list] = aurora.lists;
    if (list === undefined) throw new Error('seed without a list');
    const task = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'Task with values' });
    const text = await createField('v-field-1', { name: 'Client (values)', type: 'text', options: [], listIds: [list.id] });
    const number = await createField('v-field-2', { name: 'Effort (values)', type: 'number', options: [], listIds: [list.id] });
    const date = await createField('v-field-3', { name: 'Delivery (values)', type: 'date', options: [], listIds: [list.id] });
    const level = await createField('v-field-4', { name: 'Level (values)', type: 'dropdown', options: [{ label: 'Highest', color: 'red' }], listIds: [list.id] });
    const high = level.options[0];
    if (high === undefined) throw new Error('options missing');
    const body = {
      changes: [
        { fieldId: text.id, value: '  Acme  ' },
        { fieldId: number.id, value: 12.5 },
        { fieldId: date.id, value: '2026-11-16' },
        { fieldId: level.id, value: high.id },
      ],
    };

    const written = await api.patch(`${base()}/tasks/${task.id}/fields`, 'v-save-1', body);
    const expected = { [text.id]: 'Acme', [number.id]: 12.5, [date.id]: '2026-11-16', [level.id]: high.id };
    expect(written.status).toBe(200);
    expect(written.headers.get('Idempotency-Replayed')).toBeNull();
    expect(SetTaskFieldsResponse.parse(await written.json())).toEqual({ taskId: task.id, fields: expected });

    const replay = await api.patch(`${base()}/tasks/${task.id}/fields`, 'v-save-1', body);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(SetTaskFieldsResponse.parse(await replay.json()).fields).toEqual(expected);

    const byId = TaskFieldsOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/fields`)).json());
    const byRef = TaskFieldsOutput.parse(await (await api.get(`${base()}/tasks/${task.ref}/fields`)).json());
    expect(byId).toEqual({ taskId: task.id, fields: expected });
    expect(byRef).toEqual(byId);
    const page = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${list.id}/tasks`)).json());
    expect(page.items.find((item) => item.id === task.id)?.fields).toEqual(expected);

    const cleared = await api.patch(`${base()}/tasks/${task.id}/fields`, 'v-clear-1', {
      changes: [
        { fieldId: text.id, value: null },
        { fieldId: number.id, value: null },
      ],
    });
    expect(SetTaskFieldsResponse.parse(await cleared.json()).fields).toEqual({ [date.id]: '2026-11-16', [level.id]: high.id });
    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/activity`)).json());
    expect(history.items.filter((item) => item.operation === 'set_field_value').map((item) => item.detail)).toHaveLength(6);
  });

  it('[api:field-values-end-to-end] an inactive field in the list and an unknown option give 422 in the error format of the API, without writing; archived task, 422 on taskId', async () => {
    const [first, second] = aurora.lists;
    if (first === undefined || second === undefined) throw new Error('seed with fewer than two lists');
    const task = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: first.id, title: 'Task of errors' });
    const elsewhere = await createField('e-field-1', { name: 'Only from another list (errors)', type: 'text', options: [], listIds: [second.id] });
    const level = await createField('e-field-2', { name: 'Level (errors)', type: 'dropdown', options: [{ label: 'Highest', color: 'red' }], listIds: [first.id] });
    const number = await createField('e-field-3', { name: 'Effort (errors)', type: 'number', options: [], listIds: [first.id] });

    const inactive = await api.patch(`${base()}/tasks/${task.id}/fields`, 'e-1', { changes: [{ fieldId: elsewhere.id, value: 'x' }] });
    const unknownOption = await api.patch(`${base()}/tasks/${task.id}/fields`, 'e-2', {
      changes: [
        { fieldId: number.id, value: 1 },
        { fieldId: level.id, value: elsewhere.id },
      ],
    });
    const invalid = await api.patch(`${base()}/tasks/${task.id}/fields`, 'e-3', { changes: [{ fieldId: number.id, value: 'many' }] });
    const empty = await api.patch(`${base()}/tasks/${task.id}/fields`, 'e-4', { changes: [] });

    expect(inactive.status).toBe(422);
    const inactiveError = await errorOf(inactive);
    expect(inactiveError).toMatchObject({ code: 'validation', details: { issues: [{ path: ['changes', 0, 'fieldId'], code: 'field_not_active' }] } });
    expect(inactiveError.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await errorOf(unknownOption)).details).toEqual({ issues: [{ path: ['changes', 1, 'value'], code: 'unknown_option' }] });
    expect((await errorOf(invalid)).details).toEqual({ issues: [{ path: ['changes', 0, 'value'], code: 'invalid_value' }] });
    expect((await errorOf(empty)).details).toEqual({ issues: [{ path: ['changes'], code: 'empty_changes' }] });
    expect(TaskFieldsOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/fields`)).json()).fields).toEqual({});

    await api.post(`${base()}/tasks/archive`, 'e-archives', { tasks: [{ taskId: task.id, expectedRevision: task.revision }] });
    const archived = await api.patch(`${base()}/tasks/${task.id}/fields`, 'e-5', { changes: [{ fieldId: number.id, value: 1 }] });
    expect((await errorOf(archived)).details).toEqual({ issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect((await errorOf(await api.get(`${base()}/tasks/${task.id}/fields`))).details).toEqual({ resource: 'task' });
  });
});
