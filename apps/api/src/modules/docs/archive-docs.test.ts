import { ErrorResponse, ListArchivedDocsOutput, RestoreDocResponse, conflict, forbidden, notFound, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const DOC_ID = '019a0000-0000-7000-8000-000000009001';
const SPACE_ID = '019a0000-0000-7000-8000-000000001010';
const KEY = { 'Idempotency-Key': 'restore-doc-1' };
const HEADERS = { ...BEARER, ...KEY };

const RESTORE_URL = (doc: string = 'DOC-1', workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/docs/${doc}/restore`;
const LIST_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/archived-docs`;

const RESTORED = RestoreDocResponse.parse({ id: DOC_ID, ref: 'DOC-1', revision: 2 });
const PAGE = ListArchivedDocsOutput.parse({
  items: [{ id: DOC_ID, ref: 'DOC-1', title: 'Meeting notes', location: { kind: 'space', id: SPACE_ID }, archivedAt: '2026-11-20T10:00:00.000Z', archivedByActorId: ACTOR_ID }],
  nextCursor: null,
  total: 1,
});

const restore = (url: string, headers: Record<string, string> = HEADERS): [string, RequestInit] => [url, { method: 'POST', headers }];

function create(overrides: Partial<ApiCore> = {}) {
  const restoreDoc = vi.fn<ApiCore['restoreDoc']>(() => Promise.resolve({ response: RESTORED, replayed: false }));
  const listArchivedDocs = vi.fn<ApiCore['listArchivedDocs']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { restoreDoc, listArchivedDocs, ...overrides } }), restoreDoc, listArchivedDocs };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('[api:restore-doc-routes] routes to restore a doc and of the archived docs', () => {
  it('[api:restore-doc-routes] restoring passes the doc of the route (id or ref, without changing the case) and the key to the core and returns its response with 200, without the replay header', async () => {
    const { app, restoreDoc } = create();

    const byRef = await app.request(...restore(RESTORE_URL('doc-1')));
    const byId = await app.request(...restore(RESTORE_URL(DOC_ID)));

    expect([byRef.status, byId.status]).toEqual([200, 200]);
    expect([byRef.headers.get('Idempotency-Replayed'), byId.headers.get('Idempotency-Replayed')]).toEqual([null, null]);
    expect(RestoreDocResponse.parse(await byRef.json())).toEqual(RESTORED);
    expect(restoreDoc.mock.calls[0]).toEqual([{ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: byRef.headers.get('X-Trace-Id') }, 'doc-1', 'restore-doc-1']);
    expect(restoreDoc.mock.calls[1]?.[1]).toBe(DOC_ID);
  });

  it('[api:restore-doc-routes] the repeat returns 200 with Idempotency-Replayed: true', async () => {
    const { app } = create({ restoreDoc: () => Promise.resolve({ response: RESTORED, replayed: true }) });

    const response = await app.request(...restore(RESTORE_URL()));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(RestoreDocResponse.parse(await response.json())).toEqual(RESTORED);
  });

  it('[api:restore-doc-routes] without Idempotency-Key, or with an invalid key, gives 422 on the header without calling the core', async () => {
    const { app, restoreDoc } = create();

    const missing = await issuesOf(await app.request(...restore(RESTORE_URL(), BEARER)));
    const spaced = await issuesOf(await app.request(...restore(RESTORE_URL(), { ...BEARER, 'Idempotency-Key': 'has space' })));

    expect(missing).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(spaced.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(restoreDoc).not.toHaveBeenCalled();
  });

  it('[api:restore-doc-routes] the doc of the route empty or too big gives 422 on the path, and the workspace id that is not a UUID too, without calling the core', async () => {
    const { app, restoreDoc } = create();

    const tooLong = await issuesOf(await app.request(...restore(RESTORE_URL('D'.repeat(101)))));
    const badWorkspace = await issuesOf(await app.request(...restore(RESTORE_URL('DOC-1', 'nothing'))));

    expect(tooLong).toEqual([{ path: ['path', 'doc'], code: 'too_big' }]);
    expect(badWorkspace.map((issue) => issue.path)).toEqual([['path', 'workspaceId']]);
    expect(restoreDoc).not.toHaveBeenCalled();
  });

  it('[api:restore-doc-routes] 403, 404, 409 and 422 from the core come out with the code, the resource, the reason and its issues', async () => {
    const failing = (error: DomainFailure) => create({ restoreDoc: () => Promise.reject(error) });

    const agent = await failing(new DomainFailure(forbidden())).app.request(...restore(RESTORE_URL()));
    const missing = await failing(new DomainFailure(notFound('doc'))).app.request(...restore(RESTORE_URL()));
    const reused = await failing(new DomainFailure(conflict('idempotency'))).app.request(...restore(RESTORE_URL()));
    const active = await failing(new DomainFailure(validation([{ path: ['doc'], code: 'not_archived' }]))).app.request(...restore(RESTORE_URL()));
    const hidden = await failing(new DomainFailure(validation([{ path: ['doc'], code: 'location_archived' }]))).app.request(...restore(RESTORE_URL()));
    const bad = await failing(new DomainFailure(validation([{ path: ['doc'], code: 'invalid_locator' }]))).app.request(...restore(RESTORE_URL('abc')));

    expect(agent.status).toBe(403);
    expect(ErrorResponse.parse(await agent.json()).error.code).toBe('forbidden');
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error).toMatchObject({ details: { resource: 'doc' }, traceId: missing.headers.get('X-Trace-Id') });
    expect(reused.status).toBe(409);
    expect(ErrorResponse.parse(await reused.json()).error.details).toEqual({ reason: 'idempotency' });
    expect(await issuesOf(active)).toEqual([{ path: ['doc'], code: 'not_archived' }]);
    expect(await issuesOf(hidden)).toEqual([{ path: ['doc'], code: 'location_archived' }]);
    expect(await issuesOf(bad)).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
  });

  it('[api:restore-doc-routes] restoring: the MCP token gets 401; without a credential, 403; an Origin from outside, 403; the cookie with an allowed Origin opens', async () => {
    const { app, restoreDoc } = create();

    const mcp = await app.request(...restore(RESTORE_URL(), { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const none = await app.request(...restore(RESTORE_URL(), KEY));
    const evil = await app.request(...restore(RESTORE_URL(), { ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(...restore(RESTORE_URL(), { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(restoreDoc).toHaveBeenCalledTimes(1);
  });

  it('[api:restore-doc-routes] restoring: a workspace the person is not a member of gives 404 for workspace without calling the core', async () => {
    const { app, restoreDoc } = create();

    const response = await app.request(...restore(RESTORE_URL('DOC-1', OTHER_WORKSPACE_ID)));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    expect(restoreDoc).not.toHaveBeenCalled();
  });

  it('[api:restore-doc-routes] the list passes q, cursor and limit to the core; without them, the input goes empty', async () => {
    const { app, listArchivedDocs } = create();

    const plain = await app.request(LIST_URL(), { headers: BEARER });
    const filtered = await app.request(`${LIST_URL()}?q=${encodeURIComponent('  report  ')}&cursor=abc&limit=10`, { headers: BEARER });

    expect([plain.status, filtered.status]).toEqual([200, 200]);
    expect(ListArchivedDocsOutput.parse(await plain.json())).toEqual(PAGE);
    expect(listArchivedDocs.mock.calls.map((call) => call[1])).toEqual([{}, { q: 'report', cursor: 'abc', limit: 10 }]);
    expect(listArchivedDocs.mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: plain.headers.get('X-Trace-Id') });
  });

  it.each([
    ['limit=0', ['query', 'limit'], 'too_small'],
    ['limit=101', ['query', 'limit'], 'too_big'],
    ['limit=many', ['query', 'limit'], 'invalid_type'],
    ['cursor=', ['query', 'cursor'], 'too_small'],
    [`cursor=${'c'.repeat(1001)}`, ['query', 'cursor'], 'too_big'],
    [`q=${'q'.repeat(201)}`, ['query', 'q'], 'too_big'],
  ])('[api:restore-doc-routes] a query %s gives 422 pointing at the field, without calling the core', async (query, path, code) => {
    const { app, listArchivedDocs } = create();

    expect(await issuesOf(await app.request(`${LIST_URL()}?${query}`, { headers: BEARER }))).toEqual([{ path, code }]);
    expect(listArchivedDocs).not.toHaveBeenCalled();
  });

  it('[api:restore-doc-routes] the list: a core error comes out as it came; the MCP token and the missing credential give 401; another workspace gives 404', async () => {
    const refuse = vi.fn<ApiCore['listArchivedDocs']>(() => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]))));
    const { app } = create({ listArchivedDocs: refuse });

    expect(await issuesOf(await app.request(`${LIST_URL()}?cursor=abc`, { headers: BEARER }))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    const mcp = await app.request(LIST_URL(), { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const none = await app.request(LIST_URL());
    const other = await app.request(LIST_URL(OTHER_WORKSPACE_ID), { headers: BEARER });

    expect([mcp.status, none.status, other.status]).toEqual([401, 401, 404]);
    expect(ErrorResponse.parse(await other.json()).error.details).toEqual({ resource: 'workspace' });
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});
