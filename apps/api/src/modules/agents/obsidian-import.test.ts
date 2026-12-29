import { ErrorResponse, GetLatestImportOutput, RequestImportRetryResponse, conflict, notFound, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const IMPORT_ID = '019a0000-0000-7000-8000-0000000000b1';
const NOTE_ID = '019a0000-0000-7000-8000-0000000000b2';
const NOW = new Date('2026-11-19T15:05:00.000Z');
const LATEST_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/imports/latest`;
const FAILED_URL = (workspace: string = WORKSPACE_ID, importId: string = IMPORT_ID) => `/workspaces/${workspace}/imports/${importId}/retry-failed`;
const NOTE_URL = (workspace: string = WORKSPACE_ID, noteId: string = NOTE_ID) => `/workspaces/${workspace}/import-notes/${noteId}/retry`;
const KEY = { 'Idempotency-Key': 'retry-1' };
const HEADERS = { ...BEARER, ...KEY };

const JOB = GetLatestImportOutput.parse({
  job: {
    id: IMPORT_ID,
    vault: 'Vault',
    sessionId: '019a0000-0000-7000-8000-0000000000b3',
    sessionName: 'Import',
    agent: { id: '019a0000-0000-7000-8000-0000000000b4', name: 'Agent' },
    startedAt: '2026-11-19T15:00:00.000Z',
    finishedAt: null,
    total: 2,
    notes: [
      { id: NOTE_ID, title: 'Note', vaultPath: 'Folder/Note.md', kind: 'doc', status: 'failed', targetRef: null, location: { kind: 'space', id: '019a0000-0000-7000-8000-0000000000b5' }, tags: ['a'], unresolvedLinkCount: 1, errorCode: 'doc_too_large', attempts: 0 },
    ],
    unresolvedLinks: [{ id: '019a0000-0000-7000-8000-0000000000b6', target: 'Target', fromNoteId: NOTE_ID }],
  },
});
const QUEUED = RequestImportRetryResponse.parse({ importId: IMPORT_ID, queued: 3 });

function create(overrides: Partial<ApiCore> = {}) {
  const getLatestImport = vi.fn<ApiCore['getLatestImport']>(() => Promise.resolve(JOB));
  const requestImportRetry = vi.fn<ApiCore['requestImportRetry']>(() => Promise.resolve({ response: QUEUED, replayed: false }));
  const { app } = createTestApp({ core: { getLatestImport, requestImportRetry, ...overrides }, clock: { now: () => NOW } });
  return { app, getLatestImport, requestImportRetry };
}

function post(headers: Record<string, string>): RequestInit {
  return { method: 'POST', headers };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ROUTES = [
  { name: 'retry all', url: FAILED_URL, input: { importId: IMPORT_ID } },
  { name: 'retry one note', url: NOTE_URL, input: { noteId: NOTE_ID } },
] as const;

describe('[api:import-routes] the Obsidian import routes', () => {
  it('[api:import-routes] the read returns the latest job with the person’s context and the clock, and the null job when there was never an import', async () => {
    const { app, getLatestImport } = create();

    const response = await app.request(LATEST_URL(), { headers: BEARER });

    expect(response.status).toBe(200);
    expect(GetLatestImportOutput.parse(await response.json())).toEqual(JOB);
    expect(getLatestImport).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, NOW);

    const empty = create({ getLatestImport: () => Promise.resolve({ job: null }) });
    const none = await empty.app.request(LATEST_URL(), { headers: BEARER });
    expect(await none.json()).toEqual({ job: null });
  });

  it.each(ROUTES)('[api:import-routes] $name passes the input, the key and the context to the core and returns 200 without the repetition header', async ({ url, input }) => {
    const created = create();

    const response = await created.app.request(url(), post(HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(RequestImportRetryResponse.parse(await response.json())).toEqual(QUEUED);
    expect(created.requestImportRetry).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, input, 'retry-1');
  });

  it.each(ROUTES)('[api:import-routes] $name: the repetition returns 200 with Idempotency-Replayed: true', async ({ url }) => {
    const { app } = create({ requestImportRetry: () => Promise.resolve({ response: QUEUED, replayed: true }) });

    const response = await app.request(url(), post(HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it.each(ROUTES)('[api:import-routes] $name: without Idempotency-Key or with an invalid key gives 422 in the header, and an invalid id gives 422 in the path, without calling the core', async ({ url }) => {
    const { app, requestImportRetry } = create();

    expect(await issuesOf(await app.request(url(), post(BEARER)))).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await issuesOf(await app.request(url(), post({ ...BEARER, 'Idempotency-Key': 'has space' })))).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect((await issuesOf(await app.request(url(WORKSPACE_ID, 'not-a-uuid'), post(HEADERS)))).map((issue) => issue.path.at(-1))).toEqual([expect.stringMatching(/Id$/)]);
    expect(requestImportRetry).not.toHaveBeenCalled();
  });

  it.each(ROUTES)('[api:import-routes] $name: 404, 403, 409 and 422 from the core come out with the resource, the reason and their codes', async ({ url }) => {
    const refuse = (error: DomainFailure) => create({ requestImportRetry: () => Promise.reject(error) });

    const missing = await refuse(new DomainFailure(notFound('import'))).app.request(url(), post(HEADERS));
    const agent = await refuse(new DomainFailure({ kind: 'forbidden' })).app.request(url(), post(HEADERS));
    const reused = await refuse(new DomainFailure(conflict('idempotency'))).app.request(url(), post(HEADERS));
    const invalid = refuse(new DomainFailure(validation([{ path: [], code: 'custom' }])));

    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'import' });
    expect(agent.status).toBe(403);
    expect(reused.status).toBe(409);
    expect(ErrorResponse.parse(await reused.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect(await issuesOf(await invalid.app.request(url(), post(HEADERS)))).toEqual([{ path: [], code: 'custom' }]);
  });

  it('[api:import-routes] the read: the core’s forbidden (the agent) gives 403', async () => {
    const forbiddenRead = create({ getLatestImport: () => Promise.reject(new DomainFailure({ kind: 'forbidden' })) });
    expect((await forbiddenRead.app.request(LATEST_URL(), { headers: BEARER })).status).toBe(403);
  });

  it.each(ROUTES)('[api:import-routes] $name: the MCP token gets 401; without credentials and with a foreign Origin, 403; the cookie with an allowed Origin opens', async ({ url }) => {
    const { app, requestImportRetry } = create();

    const mcp = await app.request(url(), post({ Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const none = await app.request(url(), post(KEY));
    const evil = await app.request(url(), post({ ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(url(), post({ Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(requestImportRetry).toHaveBeenCalledTimes(1);
  });

  it('[api:import-routes] the read: the MCP token and the lack of credentials give 401; another workspace gives 404 without calling the core', async () => {
    const { app, getLatestImport, requestImportRetry } = create();

    const mcp = await app.request(LATEST_URL(), { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const none = await app.request(LATEST_URL());
    expect([mcp.status, none.status]).toEqual([401, 401]);
    for (const response of [
      await app.request(LATEST_URL(OTHER_WORKSPACE_ID), { headers: BEARER }),
      await app.request(FAILED_URL(OTHER_WORKSPACE_ID), post(HEADERS)),
      await app.request(NOTE_URL(OTHER_WORKSPACE_ID), post(HEADERS)),
    ]) {
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    }
    expect(getLatestImport).not.toHaveBeenCalled();
    expect(requestImportRetry).not.toHaveBeenCalled();
  });
});
