import {
  DeleteFieldResponse,
  ErrorResponse,
  FieldDef,
  forbidden,
  ListFieldsOutput,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const FIELD_ID = '019a0000-0000-7000-8000-000000006001';
const OPTION_ID = '019a0000-0000-7000-8000-000000006101';
const LIST_ID = '019a0000-0000-7000-8000-000000001100';
const KEY = { 'Idempotency-Key': 'field-1' };

const FIELD = FieldDef.parse({
  id: FIELD_ID,
  name: 'Urgency',
  type: 'dropdown',
  options: [{ id: OPTION_ID, label: 'High', color: 'red' }],
  listIds: [LIST_ID],
});
const DELETED = DeleteFieldResponse.parse({ id: FIELD_ID });
const DROPDOWN_BODY = { name: ' Urgency ', type: 'dropdown', options: [{ label: ' High ', color: 'red' }], listIds: [LIST_ID] };

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listFields = vi.fn<ApiCore['listFields']>(() => Promise.resolve({ items: [{ ...FIELD, taskCount: 3 }] }));
  const createField = vi.fn<ApiCore['createField']>(() => Promise.resolve({ response: FIELD, replayed: false }));
  const updateField = vi.fn<ApiCore['updateField']>(() => Promise.resolve({ response: FIELD, replayed: false }));
  const deleteField = vi.fn<ApiCore['deleteField']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const core = { listFields, createField, updateField, deleteField, ...overrides };
  return { ...createTestApp({ core }), listFields, createField, updateField, deleteField };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

function looksLikeUsage(value: unknown): value is ListFieldsOutput {
  return typeof value === 'object' && value !== null;
}

function brokenUsage(): ListFieldsOutput {
  const candidate: unknown = { items: [{ id: 'not-a-uuid', name: 'a', type: 'text', options: [], listIds: [], taskCount: 1 }] };
  if (!looksLikeUsage(candidate)) throw new Error('unreachable');
  return candidate;
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:fields] the four field routes', () => {
  it('[api:fields] GET /fields returns the fields with their usage, for the person in the session', async () => {
    const { app, listFields } = create();

    const response = await app.request(...send('GET', `${BASE}/fields`, undefined, BEARER));

    expect(response.status).toBe(200);
    expect(ListFieldsOutput.parse(await response.json()).items).toEqual([{ ...FIELD, taskCount: 3 }]);
    expect(listFields).toHaveBeenCalledWith(ctxOf(response));
  });

  it('[api:fields] POST /fields returns 201 with the field and passes the trimmed name, the options and the key to the core', async () => {
    const { app, createField } = create();

    const response = await app.request(...send('POST', `${BASE}/fields`, DROPDOWN_BODY));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(FieldDef.parse(await response.json())).toEqual(FIELD);
    expect(createField).toHaveBeenCalledWith(
      ctxOf(response),
      { name: 'Urgency', type: 'dropdown', options: [{ label: 'High', color: 'red' }], listIds: [LIST_ID] },
      'field-1',
    );
  });

  it('[api:fields] the repeat of the POST returns 200 with Idempotency-Replayed: true and the same field', async () => {
    const { app } = create({ createField: () => Promise.resolve({ response: FIELD, replayed: true }) });

    const response = await app.request(...send('POST', `${BASE}/fields`, DROPDOWN_BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(FieldDef.parse(await response.json())).toEqual(FIELD);
  });

  it('[api:fields] PATCH /fields/{fieldId} returns 200 with the field, passes the body to the core and on repeat signals Idempotency-Replayed: true', async () => {
    const { app, updateField } = create();
    const replay = create({ updateField: () => Promise.resolve({ response: FIELD, replayed: true }) });
    const body = { options: [{ id: OPTION_ID, label: 'Very high', color: 'red' }], listIds: [] };

    const response = await app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, body));
    const replayed = await replay.app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { name: 'New' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(updateField).toHaveBeenCalledWith(ctxOf(response), FIELD_ID, body, 'field-1');
    expect(FieldDef.parse(await response.json())).toEqual(FIELD);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:fields] DELETE /fields/{fieldId} returns 200 with the id, and on repeat with Idempotency-Replayed: true', async () => {
    const { app, deleteField } = create();
    const replay = create({ deleteField: () => Promise.resolve({ response: DELETED, replayed: true }) });

    const response = await app.request(...send('DELETE', `${BASE}/fields/${FIELD_ID}`));
    const replayed = await replay.app.request(...send('DELETE', `${BASE}/fields/${FIELD_ID}`));

    expect(response.status).toBe(200);
    expect(DeleteFieldResponse.parse(await response.json())).toEqual({ id: FIELD_ID });
    expect(deleteField).toHaveBeenCalledWith(ctxOf(response), FIELD_ID, 'field-1');
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:fields] the writes require the Idempotency-Key header: without it, 422 on header.idempotency-key and the core is not called', async () => {
    const { app, createField, updateField, deleteField } = create();

    const responses = [
      await app.request(...send('POST', `${BASE}/fields`, DROPDOWN_BODY, BEARER)),
      await app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { name: 'a' }, BEARER)),
      await app.request(...send('DELETE', `${BASE}/fields/${FIELD_ID}`, undefined, BEARER)),
    ];

    for (const response of responses) expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect([createField, updateField, deleteField].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:fields] an invalid body gives 422 at the field path: empty or too long name, unknown type, more than 50 options, color outside the palette and an invalid id', async () => {
    const { app, createField, updateField } = create();
    const base = { name: 'Client', type: 'text', options: [], listIds: [] };

    const blank = await issuesOf(await app.request(...send('POST', `${BASE}/fields`, { ...base, name: '   ' })));
    const long = await issuesOf(await app.request(...send('POST', `${BASE}/fields`, { ...base, name: 'a'.repeat(61) })));
    const type = await issuesOf(await app.request(...send('POST', `${BASE}/fields`, { ...base, type: 'boolean' })));
    const many = await issuesOf(
      await app.request(...send('POST', `${BASE}/fields`, { ...base, type: 'dropdown', options: Array.from({ length: 51 }, () => ({ label: 'a', color: 'red' })) })),
    );
    const color = await issuesOf(await app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { options: [{ label: 'a', color: '#fff' }] })));
    const badList = await issuesOf(await app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { listIds: ['x'] })));

    expect(blank).toEqual([{ path: ['body', 'name'], code: 'too_small' }]);
    expect(long).toEqual([{ path: ['body', 'name'], code: 'too_big' }]);
    expect(type.map((issue) => issue.path)).toEqual([['body', 'type']]);
    expect(many.map((issue) => issue.path)).toEqual([['body', 'options']]);
    expect(color.map((issue) => issue.path)).toEqual([['body', 'options', '0', 'color']]);
    expect(badList.map((issue) => issue.path)).toEqual([['body', 'listIds', '0']]);
    expect([createField, updateField].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:fields] the PATCH refuses a type in the body with 422 and the core is not called, and the field id must be a UUID', async () => {
    const { app, updateField } = create();

    const withType = await issuesOf(await app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { name: 'New', type: 'number' })));
    const badField = await issuesOf(await app.request(...send('PATCH', `${BASE}/fields/not-a-uuid`, { name: 'a' })));
    const badDelete = await issuesOf(await app.request(...send('DELETE', `${BASE}/fields/not-a-uuid`)));

    expect(withType).toEqual([{ path: ['body'], code: 'unrecognized_keys' }]);
    expect(badField).toEqual([{ path: ['path', 'fieldId'], code: 'invalid_format' }]);
    expect(badDelete).toEqual([{ path: ['path', 'fieldId'], code: 'invalid_format' }]);
    expect(updateField).not.toHaveBeenCalled();
  });

  it('[api:fields] the errors of the core arrive in the format of the API: name_taken, native_field_name, unknown_option and unknown_list in 422, the field that does not exist in 404 for field, agent in 403', async () => {
    const taken = new DomainFailure(validation([{ path: ['name'], code: 'name_taken' }]));
    const native = new DomainFailure(validation([{ path: ['name'], code: 'native_field_name' }]));
    const unknownOption = new DomainFailure(validation([{ path: ['options', 0, 'id'], code: 'unknown_option' }]));
    const unknownList = new DomainFailure(validation([{ path: ['listIds', 1], code: 'unknown_list' }]));
    const empty = new DomainFailure(validation([{ path: [], code: 'empty_changes' }]));
    const { app } = create({
      createField: () => Promise.reject(taken),
      updateField: () => Promise.reject(unknownOption),
      deleteField: () => Promise.reject(new DomainFailure(notFound('field'))),
    });
    const nativeApp = create({ createField: () => Promise.reject(native) });
    const listApp = create({ updateField: () => Promise.reject(unknownList) });
    const emptyApp = create({ updateField: () => Promise.reject(empty) });
    const forbiddenApp = create({ createField: () => Promise.reject(new DomainFailure(forbidden())) });

    const duplicated = await app.request(...send('POST', `${BASE}/fields`, DROPDOWN_BODY));
    const nativeName = await nativeApp.app.request(...send('POST', `${BASE}/fields`, DROPDOWN_BODY));
    const unknownOptionResponse = await app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { options: [{ id: OPTION_ID, label: 'a', color: 'red' }] }));
    const unknownListResponse = await listApp.app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, { listIds: [LIST_ID, LIST_ID] }));
    const emptyPatch = await emptyApp.app.request(...send('PATCH', `${BASE}/fields/${FIELD_ID}`, {}));
    const missing = await app.request(...send('DELETE', `${BASE}/fields/${FIELD_ID}`));
    const byAgent = await forbiddenApp.app.request(...send('POST', `${BASE}/fields`, DROPDOWN_BODY));

    expect(await issuesOf(duplicated)).toEqual([{ path: ['name'], code: 'name_taken' }]);
    expect(await issuesOf(nativeName)).toEqual([{ path: ['name'], code: 'native_field_name' }]);
    expect(await issuesOf(unknownOptionResponse)).toEqual([{ path: ['options', 0, 'id'], code: 'unknown_option' }]);
    expect(await issuesOf(unknownListResponse)).toEqual([{ path: ['listIds', 1], code: 'unknown_list' }]);
    expect(await issuesOf(emptyPatch)).toEqual([{ path: [], code: 'empty_changes' }]);
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'field' });
    expect(byAgent.status).toBe(403);
  });

  it('[api:fields] without a session all four routes give 401, and a response outside the contract of the core becomes an error, it does not leak to the screen', async () => {
    const { app } = create();
    const broken = create({ listFields: () => Promise.resolve(brokenUsage()) });

    const urls: [string, string][] = [
      ['GET', `${BASE}/fields`],
      ['POST', `${BASE}/fields`],
      ['PATCH', `${BASE}/fields/${FIELD_ID}`],
      ['DELETE', `${BASE}/fields/${FIELD_ID}`],
    ];
    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    expect((await broken.app.request(...send('GET', `${BASE}/fields`, undefined, BEARER))).status).toBe(500);
  });
});
