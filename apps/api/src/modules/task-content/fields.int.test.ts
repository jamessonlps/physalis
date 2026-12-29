import { DeleteFieldResponse, ErrorResponse, FieldDef, ListFieldsOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, openTestDb, seedSynthetic, setFieldValue, TEST_USER_PASSWORD, createTaskViaCore, type SeededWorkspace, type TestDb } from '@physalis/testing';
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

describe('[api:fields-end-to-end] custom fields over HTTP, against the real core', () => {
  it('[api:fields-end-to-end] create, list, edit (name, options and lists), try to change the type (422, nothing changes) and delete', async () => {
    const [first, second] = aurora.lists;
    if (first === undefined || second === undefined) throw new Error('seed with fewer than two lists');
    const task = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: first.id, title: 'Task with field' });

    const created = await api.post(`${base()}/fields`, 'field-create-1', {
      name: '  Urgency of the client ',
      type: 'dropdown',
      options: [{ label: 'High', color: 'red' }, { label: 'Low', color: 'green' }],
      listIds: [first.id],
    });
    expect(created.status).toBe(201);
    const field = FieldDef.parse(await created.json());
    expect(field).toMatchObject({ name: 'Urgency of the client', type: 'dropdown', listIds: [first.id] });
    expect(field.options.map((option) => option.label)).toEqual(['High', 'Low']);
    const replay = await api.post(`${base()}/fields`, 'field-create-1', {
      name: '  Urgency of the client ',
      type: 'dropdown',
      options: [{ label: 'High', color: 'red' }, { label: 'Low', color: 'green' }],
      listIds: [first.id],
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(FieldDef.parse(await replay.json())).toEqual(field);

    const [high, low] = field.options;
    if (high === undefined || low === undefined) throw new Error('options missing');
    await setFieldValue(testDb.db, { workspaceId: aurora.id, itemId: task.id, fieldId: field.id, fieldType: 'dropdown', optionId: low.id });
    const listed = ListFieldsOutput.parse(await (await api.get(`${base()}/fields`)).json());
    expect(listed.items.find((item) => item.id === field.id)).toEqual({ ...field, taskCount: 1 });

    const edited = await api.patch(`${base()}/fields/${field.id}`, 'field-edit-1', {
      name: 'Urgency',
      options: [{ id: high.id, label: 'Very high', color: 'red' }, { label: 'Medium', color: 'orange' }],
      listIds: [second.id],
    });
    expect(edited.status).toBe(200);
    const after = FieldDef.parse(await edited.json());
    expect(after).toMatchObject({ name: 'Urgency', listIds: [second.id] });
    expect(after.options.map((option) => option.label)).toEqual(['Very high', 'Medium']);
    expect(after.options[0]?.id).toBe(high.id);
    expect(ListFieldsOutput.parse(await (await api.get(`${base()}/fields`)).json()).items.find((item) => item.id === field.id)?.taskCount).toBe(0);

    const typed = await api.patch(`${base()}/fields/${field.id}`, 'field-edit-2', { name: 'Another name', type: 'text' });
    expect(typed.status).toBe(422);
    expect((await errorOf(typed)).details).toEqual({ issues: [{ path: ['body'], code: 'unrecognized_keys' }] });
    const unchanged = ListFieldsOutput.parse(await (await api.get(`${base()}/fields`)).json()).items.find((item) => item.id === field.id);
    expect(unchanged).toMatchObject({ name: 'Urgency', type: 'dropdown' });

    const deleted = await api.delete(`${base()}/fields/${field.id}`, 'field-delete-1');
    expect(deleted.status).toBe(200);
    expect(DeleteFieldResponse.parse(await deleted.json())).toEqual({ id: field.id });
    expect(ListFieldsOutput.parse(await (await api.get(`${base()}/fields`)).json()).items.some((item) => item.id === field.id)).toBe(false);
    expect((await errorOf(await api.delete(`${base()}/fields/${field.id}`, 'field-delete-2'))).details).toEqual({ resource: 'field' });
  });

  it('[api:fields-end-to-end] a repeated name (in another case too) and a native field name give 422 in the error format of the API, and the same key works afterwards', async () => {
    await api.post(`${base()}/fields`, 'dup-1', { name: 'Duplicate', type: 'text', options: [], listIds: [] });

    const taken = await api.post(`${base()}/fields`, 'dup-2', { name: 'DUPLICATE', type: 'text', options: [], listIds: [] });
    const native = await api.post(`${base()}/fields`, 'dup-3', { name: 'Description', type: 'text', options: [], listIds: [] });
    const error = await errorOf(taken);

    expect(taken.status).toBe(422);
    expect(error).toMatchObject({ code: 'validation', details: { issues: [{ path: ['name'], code: 'name_taken' }] } });
    expect(error.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(native.status).toBe(422);
    expect((await errorOf(native)).details).toEqual({ issues: [{ path: ['name'], code: 'native_field_name' }] });
    expect((await api.post(`${base()}/fields`, 'dup-2', { name: 'Another', type: 'text', options: [], listIds: [] })).status).toBe(201);
    expect((await api.post(`${base()}/fields`, 'dup-3', { name: 'Description long', type: 'text', options: [], listIds: [] })).status).toBe(201);
  });

  it('[api:fields-end-to-end] option and list rules: a dropdown with no option, an option on a text field, an option from elsewhere and a list from elsewhere give 422; an empty patch, 422 empty_changes; a field from elsewhere, 404', async () => {
    const created = FieldDef.parse(await (await api.post(`${base()}/fields`, 'rules-1', { name: 'Rules', type: 'text', options: [], listIds: [] })).json());
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createCore(testDb.db).createField(stranger.ctx, { name: 'Foreign', type: 'text', options: [], listIds: [] }, 'rules-2');

    const noOptions = await api.post(`${base()}/fields`, 'rules-3', { name: 'No option', type: 'dropdown', options: [], listIds: [] });
    const withOptions = await api.patch(`${base()}/fields/${created.id}`, 'rules-4', { options: [{ label: 'a', color: 'red' }] });
    const foreignList = await api.post(`${base()}/fields`, 'rules-5', { name: 'List of another', type: 'text', options: [], listIds: [stranger.listId] });
    const empty = await api.patch(`${base()}/fields/${created.id}`, 'rules-6', {});
    const alien = await api.patch(`${base()}/fields/${foreign.response.id}`, 'rules-7', { name: 'Mine' });

    expect((await errorOf(noOptions)).details).toEqual({ issues: [{ path: ['options'], code: 'options_required' }] });
    expect((await errorOf(withOptions)).details).toEqual({ issues: [{ path: ['options'], code: 'options_not_allowed' }] });
    expect((await errorOf(foreignList)).details).toEqual({ issues: [{ path: ['listIds', 0], code: 'unknown_list' }] });
    expect((await errorOf(empty)).details).toEqual({ issues: [{ path: [], code: 'empty_changes' }] });
    expect(alien.status).toBe(404);
  });
});
