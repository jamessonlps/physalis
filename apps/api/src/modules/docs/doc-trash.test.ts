import {
  ArchiveDocResponse,
  DeleteDocResponse,
  ErrorResponse,
  PurgeTrashedDocResponse,
  RestoreDocFromTrashResponse,
  forbidden,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, OTHER_WORKSPACE_ID, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const DOC_ID = '019a0000-0000-7000-8000-000000009001';
const KEY = { 'Idempotency-Key': 'doc-trash-1' };
const HEADERS = { ...BEARER, ...KEY };

const ARCHIVED = ArchiveDocResponse.parse({ id: DOC_ID, ref: 'DOC-1', revision: 2, archivedAt: '2026-11-27T10:00:00.000Z' });
const DELETED = DeleteDocResponse.parse({ id: DOC_ID, ref: 'DOC-1', revision: 2, deletedAt: '2026-11-27T10:00:00.000Z' });
const RESTORED = RestoreDocFromTrashResponse.parse({ id: DOC_ID, ref: 'DOC-1', revision: 3 });
const PURGED = PurgeTrashedDocResponse.parse({ id: DOC_ID, ref: 'DOC-1' });

type Method = 'archiveDoc' | 'deleteDoc' | 'restoreDocFromTrash' | 'purgeTrashedDoc';

const ROUTES: readonly { readonly core: Method; readonly method: string; readonly url: (doc?: string, workspace?: string) => string }[] = [
  { core: 'archiveDoc', method: 'POST', url: (doc = 'DOC-1', workspace = WORKSPACE_ID) => `/workspaces/${workspace}/docs/${doc}/archive` },
  { core: 'deleteDoc', method: 'DELETE', url: (doc = 'DOC-1', workspace = WORKSPACE_ID) => `/workspaces/${workspace}/docs/${doc}` },
  { core: 'restoreDocFromTrash', method: 'POST', url: (doc = 'DOC-1', workspace = WORKSPACE_ID) => `/workspaces/${workspace}/docs/${doc}/restore-from-trash` },
  { core: 'purgeTrashedDoc', method: 'DELETE', url: (doc = 'DOC-1', workspace = WORKSPACE_ID) => `/workspaces/${workspace}/trash/docs/${doc}` },
];

function create(overrides: Partial<ApiCore> = {}) {
  const archiveDoc = vi.fn<ApiCore['archiveDoc']>(() => Promise.resolve({ response: ARCHIVED, replayed: false }));
  const deleteDoc = vi.fn<ApiCore['deleteDoc']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const restoreDocFromTrash = vi.fn<ApiCore['restoreDocFromTrash']>(() => Promise.resolve({ response: RESTORED, replayed: false }));
  const purgeTrashedDoc = vi.fn<ApiCore['purgeTrashedDoc']>(() => Promise.resolve({ response: PURGED, replayed: false }));
  const mocks = { archiveDoc, deleteDoc, restoreDocFromTrash, purgeTrashedDoc };
  return { ...createTestApp({ core: { ...mocks, ...overrides } }), mocks };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('[api:doc-archive-trash-routes] routes to archive a doc and of the doc trash', () => {
  it('[api:doc-archive-trash-routes] each route passes the doc of the path (id or ref) and the key to the core and returns its response with 200; the repeat comes with Idempotency-Replayed', async () => {
    const { app, mocks } = create();
    const expected = { archiveDoc: ARCHIVED, deleteDoc: DELETED, restoreDocFromTrash: RESTORED, purgeTrashedDoc: PURGED };
    for (const route of ROUTES) {
      const byRef = await app.request(route.url('doc-1'), { method: route.method, headers: HEADERS });
      const byId = await app.request(route.url(DOC_ID), { method: route.method, headers: HEADERS });
      expect([byRef.status, byId.status]).toEqual([200, 200]);
      expect(byRef.headers.get('Idempotency-Replayed')).toBeNull();
      expect(await byRef.json()).toEqual(expected[route.core]);
      expect(mocks[route.core].mock.calls.map((call) => call.slice(1))).toEqual([
        ['doc-1', 'doc-trash-1'],
        [DOC_ID, 'doc-trash-1'],
      ]);
      expect(mocks[route.core].mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: byRef.headers.get('X-Trace-Id') });
    }
    const replayed = create({
      archiveDoc: () => Promise.resolve({ response: ARCHIVED, replayed: true }),
      deleteDoc: () => Promise.resolve({ response: DELETED, replayed: true }),
      restoreDocFromTrash: () => Promise.resolve({ response: RESTORED, replayed: true }),
      purgeTrashedDoc: () => Promise.resolve({ response: PURGED, replayed: true }),
    });
    for (const route of ROUTES) {
      const response = await replayed.app.request(route.url(), { method: route.method, headers: HEADERS });
      expect([route.core, response.status, response.headers.get('Idempotency-Replayed')]).toEqual([route.core, 200, 'true']);
    }
  });

  it('[api:doc-archive-trash-routes] without Idempotency-Key, with a doc too long or a workspace that is not a UUID, gives 422 without calling the core', async () => {
    const { app, mocks } = create();
    for (const route of ROUTES) {
      expect(await issuesOf(await app.request(route.url(), { method: route.method, headers: BEARER }))).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
      expect(await issuesOf(await app.request(route.url('D'.repeat(101)), { method: route.method, headers: HEADERS }))).toEqual([{ path: ['path', 'doc'], code: 'too_big' }]);
      expect((await issuesOf(await app.request(route.url('DOC-1', 'nothing'), { method: route.method, headers: HEADERS }))).map((issue) => issue.path)).toEqual([['path', 'workspaceId']]);
      expect(mocks[route.core]).not.toHaveBeenCalled();
    }
  });

  it('[api:doc-archive-trash-routes] the agent gets 403 (the core refuses), the MCP token 401 and a foreign workspace 404, the last two without calling the core', async () => {
    const refusing = create({
      archiveDoc: () => Promise.reject(new DomainFailure(forbidden())),
      deleteDoc: () => Promise.reject(new DomainFailure(forbidden())),
      restoreDocFromTrash: () => Promise.reject(new DomainFailure(forbidden())),
      purgeTrashedDoc: () => Promise.reject(new DomainFailure(forbidden())),
    });
    const { app, mocks } = create();
    for (const route of ROUTES) {
      const agent = await refusing.app.request(route.url(), { method: route.method, headers: HEADERS });
      expect([agent.status, ErrorResponse.parse(await agent.json()).error.code]).toEqual([403, 'forbidden']);
      const mcp = await app.request(route.url(), { method: route.method, headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY } });
      expect(mcp.status).toBe(401);
      const foreign = await app.request(route.url('DOC-1', OTHER_WORKSPACE_ID), { method: route.method, headers: HEADERS });
      expect(foreign.status).toBe(404);
      expect(ErrorResponse.parse(await foreign.json()).error.details).toEqual({ resource: 'workspace' });
      expect(mocks[route.core]).not.toHaveBeenCalled();
    }
  });

  it('[api:doc-archive-trash-routes] the refusals of the core come out with the code and the issues: doc_archived, not_in_trash, location_archived and the not_found of the doc', async () => {
    const refuse = (code: string) => () => Promise.reject(new DomainFailure(validation([{ path: ['doc'], code }])));
    const { app } = create({
      archiveDoc: refuse('doc_archived'),
      deleteDoc: () => Promise.reject(new DomainFailure(notFound('doc'))),
      restoreDocFromTrash: refuse('location_archived'),
      purgeTrashedDoc: refuse('not_in_trash'),
    });
    const [archive, remove, restore, purge] = ROUTES;
    if (archive === undefined || remove === undefined || restore === undefined || purge === undefined) throw new Error('four routes');

    expect(await issuesOf(await app.request(archive.url(), { method: archive.method, headers: HEADERS }))).toEqual([{ path: ['doc'], code: 'doc_archived' }]);
    const missing = await app.request(remove.url(), { method: remove.method, headers: HEADERS });
    expect([missing.status, ErrorResponse.parse(await missing.json()).error.details]).toEqual([404, { resource: 'doc' }]);
    expect(await issuesOf(await app.request(restore.url(), { method: restore.method, headers: HEADERS }))).toEqual([{ path: ['doc'], code: 'location_archived' }]);
    expect(await issuesOf(await app.request(purge.url(), { method: purge.method, headers: HEADERS }))).toEqual([{ path: ['doc'], code: 'not_in_trash' }]);
  });
});
