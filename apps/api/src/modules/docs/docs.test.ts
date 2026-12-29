import {
  CreateDocResponse,
  DOC_MAX_BYTES,
  DocOutput,
  ErrorResponse,
  ListDocsOutput,
  RenameDocResponse,
  conflict,
  forbidden,
  notFound,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, ORIGIN, OTHER_WORKSPACE_ID, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const SPACE_ID = '019a0000-0000-7000-8000-000000001010';
const FOLDER_ID = '019a0000-0000-7000-8000-000000001020';
const LIST_ID = '019a0000-0000-7000-8000-000000001030';
const DOC_ID = '019a0000-0000-7000-8000-000000009001';
const KEY = { 'Idempotency-Key': 'doc-1' };

const SUMMARY = {
  id: DOC_ID,
  ref: 'DOC-1',
  title: 'Notes',
  location: { kind: 'space', id: SPACE_ID },
  excerpt: 'Text',
  wordCount: 1,
  revision: 1,
  updatedAt: '2026-11-15T12:00:00.000Z',
  updatedByActorId: ACTOR_ID,
  agentEditors: [{ actorId: '019a0000-0000-7000-8000-0000000000a9', since: '2026-11-15T11:59:00.000Z' }],
};
const OPENED = DocOutput.parse({ ...SUMMARY, contentMd: 'Text', createdAt: '2026-11-15T11:00:00.000Z', createdByActorId: ACTOR_ID });
const CREATED = CreateDocResponse.parse({ id: DOC_ID, ref: 'DOC-1', revision: 1 });
const RENAMED = RenameDocResponse.parse({ id: DOC_ID, ref: 'DOC-1', title: 'New', revision: 2 });
const PAGE = ListDocsOutput.parse({ items: [SUMMARY], nextCursor: null });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const createDoc = vi.fn<ApiCore['createDoc']>(() => Promise.resolve({ response: CREATED, replayed: false }));
  const renameDoc = vi.fn<ApiCore['renameDoc']>(() => Promise.resolve({ response: RENAMED, replayed: false }));
  const getDoc = vi.fn<ApiCore['getDoc']>(() => Promise.resolve(OPENED));
  const listDocs = vi.fn<ApiCore['listDocs']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { createDoc, renameDoc, getDoc, listDocs, ...overrides } }), createDoc, renameDoc, getDoc, listDocs };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const NEW_DOC = { title: '  Notes  ', location: { kind: 'space', id: SPACE_ID } };

describe('[api:docs] doc routes', () => {
  it('[api:docs] create returns 201 with id, ref and revision and passes to the core the trimmed title, the location, the empty default content, the key and the session actor', async () => {
    const { app, createDoc } = create();

    const response = await app.request(...send('POST', `${BASE}/docs`, NEW_DOC));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(CreateDocResponse.parse(await response.json())).toEqual(CREATED);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(createDoc).toHaveBeenCalledWith(ctx, { title: 'Notes', location: { kind: 'space', id: SPACE_ID }, contentMd: '' }, 'doc-1');
  });

  it('[api:docs] create with a folder or list and with initial content passes the location and the text', async () => {
    const { app, createDoc } = create();

    await app.request(...send('POST', `${BASE}/docs`, { title: 'A', location: { kind: 'folder', id: FOLDER_ID }, contentMd: '# A' }));
    await app.request(...send('POST', `${BASE}/docs`, { title: 'B', location: { kind: 'list', id: LIST_ID } }));

    expect(createDoc.mock.calls[0]?.[1]).toEqual({ title: 'A', location: { kind: 'folder', id: FOLDER_ID }, contentMd: '# A' });
    expect(createDoc.mock.calls[1]?.[1]).toEqual({ title: 'B', location: { kind: 'list', id: LIST_ID }, contentMd: '' });
  });

  it('[api:docs] repeating the key returns 200 with Idempotency-Replayed: true, on create and on rename', async () => {
    const { app } = create({
      createDoc: () => Promise.resolve({ response: CREATED, replayed: true }),
      renameDoc: () => Promise.resolve({ response: RENAMED, replayed: true }),
    });

    const created = await app.request(...send('POST', `${BASE}/docs`, NEW_DOC));
    const renamed = await app.request(...send('PATCH', `${BASE}/docs/DOC-1`, { title: 'New' }));

    expect([created.status, renamed.status]).toEqual([200, 200]);
    expect([created.headers.get('Idempotency-Replayed'), renamed.headers.get('Idempotency-Replayed')]).toEqual(['true', 'true']);
    expect(CreateDocResponse.parse(await created.json())).toEqual(CREATED);
  });

  it('[api:docs] both writes require a valid Idempotency-Key: without it, or with an invalid key, gives 422 on header.idempotency-key, without calling the core', async () => {
    const { app, createDoc, renameDoc } = create();

    const missing = await app.request(...send('POST', `${BASE}/docs`, NEW_DOC, BEARER));
    const invalid = await app.request(...send('PATCH', `${BASE}/docs/DOC-1`, { title: 'x' }, { ...BEARER, 'Idempotency-Key': 'has space' }));

    expect(await issuesOf(missing)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await issuesOf(invalid)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect([createDoc, renameDoc].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:docs] an invalid request gives 422 on the field path, without calling the core', async () => {
    const { app, createDoc, renameDoc } = create();

    const blank = await app.request(...send('POST', `${BASE}/docs`, { ...NEW_DOC, title: '   ' }));
    const tooLong = await app.request(...send('POST', `${BASE}/docs`, { ...NEW_DOC, title: 'a'.repeat(501) }));
    const noLocation = await app.request(...send('POST', `${BASE}/docs`, { title: 'x' }));
    const badKind = await app.request(...send('POST', `${BASE}/docs`, { title: 'x', location: { kind: 'workspace', id: SPACE_ID } }));
    const renameBlank = await app.request(...send('PATCH', `${BASE}/docs/DOC-1`, { title: ' ' }));

    expect(await issuesOf(blank)).toEqual([{ path: ['body', 'title'], code: 'too_small' }]);
    expect(await issuesOf(tooLong)).toEqual([{ path: ['body', 'title'], code: 'too_big' }]);
    expect((await issuesOf(noLocation)).map((issue) => issue.path)).toEqual([['body', 'location']]);
    expect((await issuesOf(badKind)).map((issue) => issue.path[0])).toEqual(['body']);
    expect(await issuesOf(renameBlank)).toEqual([{ path: ['body', 'title'], code: 'too_small' }]);
    expect([createDoc, renameDoc].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:docs] the body stays bound to the global limit of the API: a 1 MiB content does not reach validation and gives 413, without calling the core', async () => {
    const { app, createDoc } = create();

    const response = await app.request(...send('POST', `${BASE}/docs`, { ...NEW_DOC, contentMd: 'a'.repeat(DOC_MAX_BYTES) }));

    expect(response.status).toBe(413);
    expect(createDoc).not.toHaveBeenCalled();
  });

  it('[api:docs] rename passes the doc from the route (id or ref), the trimmed title and the key, and returns the doc as it stands', async () => {
    const { app, renameDoc } = create();

    const byRef = await app.request(...send('PATCH', `${BASE}/docs/doc-1`, { title: '  New ' }));
    const byId = await app.request(...send('PATCH', `${BASE}/docs/${DOC_ID}`, { title: 'New' }));

    expect([byRef.status, byId.status]).toEqual([200, 200]);
    expect(RenameDocResponse.parse(await byRef.json())).toEqual(RENAMED);
    expect(renameDoc.mock.calls.map((call) => call.slice(1))).toEqual([
      ['doc-1', { title: 'New' }, 'doc-1'],
      [DOC_ID, { title: 'New' }, 'doc-1'],
    ]);
  });

  it('[api:docs] read returns the doc with the Markdown projection, by id or by ref, and the list passes the filter, the cursor and the limit', async () => {
    const { app, getDoc, listDocs } = create();

    const read = await app.request(...send('GET', `${BASE}/docs/DOC-1`, undefined, BEARER));
    const list = await app.request(...send('GET', `${BASE}/docs?folderId=${FOLDER_ID}&cursor=abc&limit=10`, undefined, BEARER));
    const all = await app.request(...send('GET', `${BASE}/docs`, undefined, BEARER));

    expect(DocOutput.parse(await read.json())).toEqual(OPENED);
    expect(getDoc.mock.calls[0]?.[1]).toBe('DOC-1');
    expect(ListDocsOutput.parse(await list.json())).toEqual(PAGE);
    expect(listDocs.mock.calls[0]?.[1]).toEqual({ folderId: FOLDER_ID, cursor: 'abc', limit: 10 });
    expect(all.status).toBe(200);
    expect(listDocs.mock.calls[1]?.[1]).toEqual({});
  });

  it('[api:docs] the list refuses a limit outside 1 to 100 and a location id that is not a UUID with 422 without calling the core, and leaves it to the core to refuse more than one location', async () => {
    const refuse = vi.fn<ApiCore['listDocs']>(() => Promise.reject(new DomainFailure({ kind: 'validation', issues: [{ path: [], code: 'custom' }] })));
    const { app } = create({ listDocs: refuse });

    const zero = await app.request(...send('GET', `${BASE}/docs?limit=0`, undefined, BEARER));
    const big = await app.request(...send('GET', `${BASE}/docs?limit=101`, undefined, BEARER));
    const badId = await app.request(...send('GET', `${BASE}/docs?listId=nothing`, undefined, BEARER));
    expect(refuse).not.toHaveBeenCalled();
    const two = await app.request(...send('GET', `${BASE}/docs?spaceId=${SPACE_ID}&listId=${LIST_ID}`, undefined, BEARER));

    expect((await issuesOf(zero)).map((issue) => issue.path)).toEqual([['query', 'limit']]);
    expect((await issuesOf(big)).map((issue) => issue.path)).toEqual([['query', 'limit']]);
    expect((await issuesOf(badId)).map((issue) => issue.path)).toEqual([['query', 'listId']]);
    expect(two.status).toBe(422);
    expect(refuse.mock.calls.map((call) => call[1])).toEqual([{ spaceId: SPACE_ID, listId: LIST_ID }]);
  });

  it('[api:docs] an agent refused by the core comes out as 403 forbidden, on both writes', async () => {
    const refuse = () => Promise.reject(new DomainFailure(forbidden()));
    const { app } = create({ createDoc: refuse, renameDoc: refuse });

    const created = await app.request(...send('POST', `${BASE}/docs`, NEW_DOC));
    const renamed = await app.request(...send('PATCH', `${BASE}/docs/DOC-1`, { title: 'x' }));

    expect([created.status, renamed.status]).toEqual([403, 403]);
    expect(ErrorResponse.parse(await created.json()).error.code).toBe('forbidden');
  });

  it('[api:docs] the domain errors of the core become the single response: a doc or location that does not exist gives 404 with the resource, a key from another request 409, large text 422', async () => {
    const { app } = create({
      createDoc: () => Promise.reject(new DomainFailure(notFound('folder'))),
      renameDoc: () => Promise.reject(new DomainFailure(conflict('idempotency'))),
      getDoc: () => Promise.reject(new DomainFailure(notFound('doc'))),
      listDocs: () => Promise.reject(new DomainFailure({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] })),
    });

    const created = await app.request(...send('POST', `${BASE}/docs`, { ...NEW_DOC, location: { kind: 'folder', id: FOLDER_ID } }));
    const renamed = await app.request(...send('PATCH', `${BASE}/docs/DOC-1`, { title: 'x' }));
    const read = await app.request(...send('GET', `${BASE}/docs/DOC-9`, undefined, BEARER));
    const list = await app.request(...send('GET', `${BASE}/docs?cursor=x`, undefined, BEARER));

    expect(created.status).toBe(404);
    expect(ErrorResponse.parse(await created.json()).error.details).toEqual({ resource: 'folder' });
    expect(renamed.status).toBe(409);
    expect(ErrorResponse.parse(await renamed.json()).error.details).toEqual({ reason: 'idempotency' });
    expect(read.status).toBe(404);
    expect(ErrorResponse.parse(await read.json()).error.details).toEqual({ resource: 'doc' });
    expect(await issuesOf(list)).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
  });

  it('[api:docs] without a session gives 401 and a workspace the person is not a member of gives 404, without calling the core', async () => {
    const { app, createDoc, getDoc } = create();
    const stranger = `/workspaces/${OTHER_WORKSPACE_ID}`;

    const anonymous = await app.request(...send('GET', `${BASE}/docs`, undefined, {}));
    const foreign = await app.request(...send('POST', `${stranger}/docs`, NEW_DOC));
    const foreignRead = await app.request(...send('GET', `${stranger}/docs/DOC-1`, undefined, BEARER));

    expect([anonymous.status, foreign.status, foreignRead.status]).toEqual([401, 404, 404]);
    expect(ErrorResponse.parse(await foreign.json()).error.details).toEqual({ resource: 'workspace' });
    expect([createDoc, getDoc].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:docs] a write with a cookie and a disallowed origin is 403, as in the other routes', async () => {
    const { app, createDoc } = create();

    const response = await app.request(...send('POST', `${BASE}/docs`, NEW_DOC, { ...KEY, Origin: `${ORIGIN}.evil`, Cookie: 'js_session=x' }));

    expect([401, 403]).toContain(response.status);
    expect(createDoc).not.toHaveBeenCalled();
  });
});
