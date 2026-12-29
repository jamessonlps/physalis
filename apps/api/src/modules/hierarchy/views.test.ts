import {
  conflict,
  DeleteViewResponse,
  ErrorResponse,
  forbidden,
  ListViewsOutput,
  notFound,
  validation,
  View,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const LIST_ID = '019a0000-0000-7000-8000-000000001100';
const VIEW_ID = '019a0000-0000-7000-8000-000000007001';
const TAG_ID = '019a0000-0000-7000-8000-000000005001';
const FIELD_ID = '019a0000-0000-7000-8000-000000006001';
const URL = `${BASE}/lists/${LIST_ID}/views`;
const VIEW_URL = `${URL}/${VIEW_ID}`;
const ORIGIN_URL = `${BASE}/lists/${LIST_ID}/origin-views`;
const KEY = { 'Idempotency-Key': 'view-1' };

const OPTIONS = {
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [TAG_ID],
  cardFieldIds: [FIELD_ID],
  query: '',
  filter: null,
};
const VIEW = View.parse({ id: VIEW_ID, kind: 'board', name: 'My view', builtIn: false, options: OPTIONS, revision: 1 });
const DELETED = DeleteViewResponse.parse({ id: VIEW_ID });
const CREATE_BODY = { kind: 'board', name: '  My view  ', options: OPTIONS };

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listViews = vi.fn<ApiCore['listViews']>(() => Promise.resolve({ items: [VIEW] }));
  const createView = vi.fn<ApiCore['createView']>(() => Promise.resolve({ response: VIEW, replayed: false }));
  const updateView = vi.fn<ApiCore['updateView']>(() => Promise.resolve({ response: VIEW, replayed: false }));
  const deleteView = vi.fn<ApiCore['deleteView']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const saveOriginView = vi.fn<ApiCore['saveOriginView']>(() => Promise.resolve({ response: VIEW, replayed: false }));
  const core = { listViews, createView, updateView, deleteView, saveOriginView, ...overrides };
  return { ...createTestApp({ core }), listViews, createView, updateView, deleteView, saveOriginView };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:views] the five view routes', () => {
  it('[api:views] GET /lists/{listId}/views returns the views that have a row for the session’s person', async () => {
    const { app, listViews } = create();

    const response = await app.request(...send('GET', URL, undefined, BEARER));

    expect(response.status).toBe(200);
    expect(ListViewsOutput.parse(await response.json()).items).toEqual([VIEW]);
    expect(listViews).toHaveBeenCalledWith(ctxOf(response), LIST_ID);
  });

  it('[api:views] POST returns 201 with the view and passes the trimmed name and the key to the core; repeating returns 200 with Idempotency-Replayed', async () => {
    const { app, createView } = create();
    const replay = create({ createView: () => Promise.resolve({ response: VIEW, replayed: true }) });

    const response = await app.request(...send('POST', URL, CREATE_BODY));
    const replayed = await replay.app.request(...send('POST', URL, CREATE_BODY));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(View.parse(await response.json())).toEqual(VIEW);
    expect(createView).toHaveBeenCalledWith(ctxOf(response), LIST_ID, { kind: 'board', name: 'My view', options: OPTIONS }, 'view-1');
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
    expect(View.parse(await replayed.json())).toEqual(VIEW);
  });

  it('[api:views] PATCH and PUT origin-views return 200, pass the body and the key to the core and, on repetition, flag Idempotency-Replayed', async () => {
    const { app, updateView, saveOriginView } = create();
    const replay = create({
      updateView: () => Promise.resolve({ response: VIEW, replayed: true }),
      saveOriginView: () => Promise.resolve({ response: VIEW, replayed: true }),
    });
    const patch = { expectedRevision: 3, name: 'Other' };
    const origin = { kind: 'list', expectedRevision: null, options: OPTIONS };

    const updated = await app.request(...send('PATCH', VIEW_URL, patch));
    const saved = await app.request(...send('PUT', ORIGIN_URL, origin));
    const updatedAgain = await replay.app.request(...send('PATCH', VIEW_URL, patch));
    const savedAgain = await replay.app.request(...send('PUT', ORIGIN_URL, origin));

    expect(updated.status).toBe(200);
    expect(updated.headers.get('Idempotency-Replayed')).toBeNull();
    expect(updateView).toHaveBeenCalledWith(ctxOf(updated), LIST_ID, VIEW_ID, patch, 'view-1');
    expect(saved.status).toBe(200);
    expect(saveOriginView).toHaveBeenCalledWith(ctxOf(saved), LIST_ID, origin, 'view-1');
    expect(View.parse(await saved.json())).toEqual(VIEW);
    expect(updatedAgain.headers.get('Idempotency-Replayed')).toBe('true');
    expect(savedAgain.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:views] DELETE returns 200 with the id, and on repetition with Idempotency-Replayed: true', async () => {
    const { app, deleteView } = create();
    const replay = create({ deleteView: () => Promise.resolve({ response: DELETED, replayed: true }) });

    const response = await app.request(...send('DELETE', VIEW_URL));
    const replayed = await replay.app.request(...send('DELETE', VIEW_URL));

    expect(response.status).toBe(200);
    expect(DeleteViewResponse.parse(await response.json())).toEqual({ id: VIEW_ID });
    expect(deleteView).toHaveBeenCalledWith(ctxOf(response), LIST_ID, VIEW_ID, 'view-1');
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:views] the writes require the Idempotency-Key header: without it, 422 at header.idempotency-key and the core is not called', async () => {
    const { app, createView, updateView, deleteView, saveOriginView } = create();

    const responses = [
      await app.request(...send('POST', URL, CREATE_BODY, BEARER)),
      await app.request(...send('PATCH', VIEW_URL, { expectedRevision: 1, name: 'a' }, BEARER)),
      await app.request(...send('DELETE', VIEW_URL, undefined, BEARER)),
      await app.request(...send('PUT', ORIGIN_URL, { kind: 'list', expectedRevision: null, options: OPTIONS }, BEARER)),
    ];

    for (const response of responses) expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect([createView, updateView, deleteView, saveOriginView].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('[api:views] an invalid body returns 422 at the field path: name, type, version, grouping, column, filter, extra field and revision', async () => {
    const { app, createView, updateView, saveOriginView } = create();
    const paths = async (response: Response) => (await issuesOf(response)).map((issue) => issue.path);

    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, name: '   ' })))).toEqual([['body', 'name']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, name: 'a'.repeat(101) })))).toEqual([['body', 'name']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, kind: 'grid' })))).toEqual([['body', 'kind']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, options: { ...OPTIONS, version: 2 } })))).toEqual([['body', 'options', 'version']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, options: { ...OPTIONS, groupBy: 'field:x' } })))).toEqual([['body', 'options', 'groupBy']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, options: { ...OPTIONS, columns: ['title'] } })))).toEqual([['body', 'options', 'columns', '0']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, options: { ...OPTIONS, filter: {} } })))).toEqual([['body', 'options', 'filter']]);
    expect(await paths(await app.request(...send('POST', URL, { ...CREATE_BODY, options: { ...OPTIONS, extra: 1 } })))).toEqual([['body', 'options']]);
    expect(await paths(await app.request(...send('PATCH', VIEW_URL, { name: 'a' })))).toEqual([['body', 'expectedRevision']]);
    expect(await paths(await app.request(...send('PUT', ORIGIN_URL, { kind: 'list', options: OPTIONS })))).toEqual([['body', 'expectedRevision']]);
    expect(await paths(await app.request(...send('PATCH', `${URL}/not-a-uuid`, { expectedRevision: 1, name: 'a' })))).toEqual([['path', 'viewId']]);
    expect(await paths(await app.request(...send('GET', `${BASE}/lists/not-a-uuid/views`, undefined, BEARER)))).toEqual([['path', 'listId']]);
    expect([createView, updateView, saveOriginView].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:views] the core’s errors arrive in the API format: 404 for a list and a view, 409 for a revision, 403 for an agent, and each 422 with the right path', async () => {
    const fail = (error: DomainFailure) => ({
      listViews: () => Promise.reject(error),
      createView: () => Promise.reject(error),
      updateView: () => Promise.reject(error),
      deleteView: () => Promise.reject(error),
      saveOriginView: () => Promise.reject(error),
    });
    const body = { expectedRevision: 1, name: 'a' };

    const noList = create(fail(new DomainFailure(notFound('list'))));
    const noView = create(fail(new DomainFailure(notFound('view'))));
    const stale = create(fail(new DomainFailure(conflict('revision'))));
    const agent = create(fail(new DomainFailure(forbidden())));

    const list = await noList.app.request(...send('GET', URL, undefined, BEARER));
    const view = await noView.app.request(...send('DELETE', VIEW_URL));
    const revision = await stale.app.request(...send('PATCH', VIEW_URL, body));
    const origin = await stale.app.request(...send('PUT', ORIGIN_URL, { kind: 'list', expectedRevision: 2, options: OPTIONS }));
    const byAgent = await agent.app.request(...send('POST', URL, CREATE_BODY));

    expect(list.status).toBe(404);
    expect(ErrorResponse.parse(await list.json()).error.details).toEqual({ resource: 'list' });
    expect(view.status).toBe(404);
    expect(ErrorResponse.parse(await view.json()).error.details).toEqual({ resource: 'view' });
    for (const response of [revision, origin]) {
      expect(response.status).toBe(409);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ reason: 'revision' });
    }
    expect(byAgent.status).toBe(403);

    const cases: [string, ValidationIssue[], string, string, unknown][] = [
      ['PATCH', [{ path: ['viewId'], code: 'built_in_view' }], VIEW_URL, 'updateView', { expectedRevision: 1, name: 'a' }],
      ['POST', [{ path: ['kind'], code: 'too_many_views' }], URL, 'createView', CREATE_BODY],
      ['PATCH', [{ path: [], code: 'empty_update' }], VIEW_URL, 'updateView', { expectedRevision: 1 }],
      ['POST', [{ path: ['options', 'tagIds', 0], code: 'unknown_tag' }], URL, 'createView', CREATE_BODY],
      ['POST', [{ path: ['options', 'cardFieldIds', 0], code: 'unknown_field' }], URL, 'createView', CREATE_BODY],
      ['PUT', [{ path: ['options', 'groupBy'], code: 'invalid_group_by' }], ORIGIN_URL, 'saveOriginView', { kind: 'list', expectedRevision: null, options: OPTIONS }],
      ['POST', [{ path: ['options', 'columns', 1], code: 'duplicate_value' }], URL, 'createView', CREATE_BODY],
    ];
    for (const [method, issues, url, name, requestBody] of cases) {
      const failing = create({ [name]: () => Promise.reject(new DomainFailure(validation(issues))) });
      expect(await issuesOf(await failing.app.request(...send(method, url, requestBody))), `${method} ${name}`).toEqual(issues);
    }
  });

  it('[api:views] without a session the five routes return 401', async () => {
    const { app } = create();

    const urls: [string, string][] = [
      ['GET', URL],
      ['POST', URL],
      ['PATCH', VIEW_URL],
      ['DELETE', VIEW_URL],
      ['PUT', ORIGIN_URL],
    ];
    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
  });
});
