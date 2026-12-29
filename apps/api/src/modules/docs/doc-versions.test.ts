import {
  DocRestoreOutcome,
  DocVersionOutput,
  ErrorResponse,
  ListDocVersionsOutput,
  RestoreDocVersionResponse,
  conflict,
  forbidden,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const MARK = '[api:doc-versions-routes]';
const VERSION_ID = '019a0000-0000-7000-8000-000000009101';
const BASE_ID = '019a0000-0000-7000-8000-000000009102';
const OPERATION_ID = '019a0000-0000-7000-8000-000000009103';
const KEY = { 'Idempotency-Key': 'restore-version-1' };
const JSON_HEADERS = { ...BEARER, ...KEY, 'Content-Type': 'application/json' };

const BASE = (doc: string = 'DOC-1', workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/docs/${doc}`;
const LIST_URL = (doc?: string, workspace?: string) => `${BASE(doc, workspace)}/versions`;
const VERSION_URL = (version: string = VERSION_ID) => `${BASE()}/versions/${version}`;
const RESTORE_URL = (version: string = VERSION_ID) => `${BASE()}/versions/${version}/restore`;
const OUTCOME_URL = (operation: string = OPERATION_ID) => `${BASE()}/restores/${operation}`;

const ITEM = {
  id: VERSION_ID,
  seq: 2,
  via: 'editor',
  authors: [{ id: ACTOR_ID, name: 'Person', kind: 'user' }],
  createdAt: '2026-11-30T10:00:00.000Z',
  updatedAt: '2026-11-30T10:05:00.000Z',
  summary: { added: 1, removed: 0, changed: 0 },
  origin: { kind: 'none' },
  current: false,
};
const PAGE = ListDocVersionsOutput.parse({ items: [ITEM], nextCursor: null, current: BASE_ID });
const VERSION = DocVersionOutput.parse({
  version: ITEM,
  contentMd: 'A.\n\nB.\n',
  blocks: [
    { id: 'b1', markdown: 'A.' },
    { id: 'b2', markdown: 'B.' },
  ],
  compare: 'current',
  comparedWith: BASE_ID,
  hunks: [{ id: 'c:0123456789abcdef', kind: 'removed', before: [{ id: 'b2', markdown: 'B.' }], after: [] }],
});
const QUEUED = RestoreDocVersionResponse.parse({ kind: 'queued', operationId: OPERATION_ID });
const OUTCOME = DocRestoreOutcome.parse({ state: 'applied', errorCode: null, versionId: VERSION_ID, previousVersionId: BASE_ID });

function create(overrides: Partial<ApiCore> = {}) {
  const listDocVersions = vi.fn<ApiCore['listDocVersions']>(() => Promise.resolve(PAGE));
  const readDocVersion = vi.fn<ApiCore['readDocVersion']>(() => Promise.resolve(VERSION));
  const restoreDocVersion = vi.fn<ApiCore['restoreDocVersion']>(() => Promise.resolve({ response: QUEUED, replayed: false }));
  const readDocRestore = vi.fn<ApiCore['readDocRestore']>(() => Promise.resolve(OUTCOME));
  return {
    ...createTestApp({ core: { listDocVersions, readDocVersion, restoreDocVersion, readDocRestore, ...overrides } }),
    listDocVersions,
    readDocVersion,
    restoreDocVersion,
    readDocRestore,
  };
}

const restore = (body: unknown, headers: Record<string, string> = JSON_HEADERS, url = RESTORE_URL()): [string, RequestInit] => [url, { method: 'POST', headers, body: JSON.stringify(body) }];

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe(`${MARK} the routes of the doc version history`, () => {
  it(`${MARK} the list passes the doc and the cursor; the version passes the comparison, previous by default`, async () => {
    const { app, listDocVersions, readDocVersion } = create();

    const first = await app.request(LIST_URL('doc-1'), { headers: BEARER });
    const next = await app.request(`${LIST_URL()}?cursor=abc`, { headers: BEARER });
    const byDefault = await app.request(VERSION_URL(), { headers: BEARER });
    const current = await app.request(`${VERSION_URL()}?compare=current`, { headers: BEARER });

    expect([first.status, next.status, byDefault.status, current.status]).toEqual([200, 200, 200, 200]);
    expect(ListDocVersionsOutput.parse(await first.json())).toEqual(PAGE);
    expect(DocVersionOutput.parse(await current.json())).toEqual(VERSION);
    expect(listDocVersions.mock.calls.map((call) => call.slice(1))).toEqual([['doc-1', {}], ['DOC-1', { cursor: 'abc' }]]);
    expect(readDocVersion.mock.calls.map((call) => call.slice(1))).toEqual([
      ['DOC-1', VERSION_ID, {}],
      ['DOC-1', VERSION_ID, { compare: 'current' }],
    ]);
    expect(listDocVersions.mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: first.headers.get('X-Trace-Id') });
  });

  it(`${MARK} the list passes the limit, alone or with the cursor; a limit outside 1 to 50 gives 422 without calling the core`, async () => {
    const { app, listDocVersions } = create();
    expect((await app.request(`${LIST_URL()}?limit=5`, { headers: BEARER })).status).toBe(200);
    expect((await app.request(`${LIST_URL()}?limit=50&cursor=abc`, { headers: BEARER })).status).toBe(200);
    expect(listDocVersions.mock.calls.map((call) => call.slice(1))).toEqual([
      ['DOC-1', { limit: 5 }],
      ['DOC-1', { cursor: 'abc', limit: 50 }],
    ]);
    for (const limit of ['0', '51', 'x', '1.5']) expect((await app.request(`${LIST_URL()}?limit=${limit}`, { headers: BEARER })).status, limit).toBe(422);
    expect(listDocVersions).toHaveBeenCalledTimes(2);
  });

  it(`${MARK} a compare outside the list and a malformed version id give 422 without calling the core`, async () => {
    const { app, readDocVersion } = create();

    expect((await issuesOf(await app.request(`${VERSION_URL()}?compare=everything`, { headers: BEARER }))).map((issue) => issue.path)).toEqual([['query', 'compare']]);
    expect((await issuesOf(await app.request(VERSION_URL('nothing'), { headers: BEARER }))).map((issue) => issue.path)).toEqual([['path', 'versionId']]);
    expect(readDocVersion).not.toHaveBeenCalled();
  });

  it(`${MARK} the restore passes the body and the key; the repeat comes with Idempotency-Replayed: true`, async () => {
    const { app, restoreDocVersion } = create();

    const whole = await app.request(...restore({ baseVersionId: BASE_ID }));
    const passages = await app.request(...restore({ baseVersionId: BASE_ID, hunks: ['c:0123456789abcdef'] }));

    expect([whole.status, passages.status]).toEqual([200, 200]);
    expect(whole.headers.get('Idempotency-Replayed')).toBeNull();
    expect(RestoreDocVersionResponse.parse(await whole.json())).toEqual(QUEUED);
    expect(restoreDocVersion.mock.calls.map((call) => call.slice(1))).toEqual([
      ['DOC-1', VERSION_ID, { baseVersionId: BASE_ID }, 'restore-version-1'],
      ['DOC-1', VERSION_ID, { baseVersionId: BASE_ID, hunks: ['c:0123456789abcdef'] }, 'restore-version-1'],
    ]);

    const replayed = await create({ restoreDocVersion: () => Promise.resolve({ response: QUEUED, replayed: true }) }).app.request(...restore({ baseVersionId: BASE_ID }));
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it(`${MARK} without the key, with empty, repeated or previous-comparison passages, an unknown field or no base, 422 without calling the core`, async () => {
    const { app, restoreDocVersion } = create();

    const noKey = await issuesOf(await app.request(...restore({ baseVersionId: BASE_ID }, { ...BEARER, 'Content-Type': 'application/json' })));
    const empty = await issuesOf(await app.request(...restore({ baseVersionId: BASE_ID, hunks: [] })));
    const repeated = await issuesOf(await app.request(...restore({ baseVersionId: BASE_ID, hunks: ['c:0123456789abcdef', 'c:0123456789abcdef'] })));
    const previous = await issuesOf(await app.request(...restore({ baseVersionId: BASE_ID, hunks: ['p:0123456789abcdef'] })));
    const extra = await issuesOf(await app.request(...restore({ baseVersionId: BASE_ID, textValue: 'x' })));
    const noBase = await issuesOf(await app.request(...restore({})));

    expect(noKey.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(empty.map((issue) => issue.path)).toEqual([['body', 'hunks']]);
    expect(repeated.map((issue) => issue.path)).toEqual([['body', 'hunks']]);
    expect(previous.map((issue) => issue.path)).toEqual([['body', 'hunks', '0']]);
    expect(extra.map((issue) => issue.code)).toEqual(['unrecognized_keys']);
    expect(noBase.map((issue) => issue.path)).toEqual([['body', 'baseVersionId']]);
    expect(restoreDocVersion).not.toHaveBeenCalled();
  });

  it(`${MARK} the outcome passes the operation; a malformed operation id gives 422`, async () => {
    const { app, readDocRestore } = create();

    const response = await app.request(OUTCOME_URL(), { headers: BEARER });

    expect(response.status).toBe(200);
    expect(DocRestoreOutcome.parse(await response.json())).toEqual(OUTCOME);
    expect(readDocRestore.mock.calls[0]?.slice(1)).toEqual(['DOC-1', OPERATION_ID]);
    expect((await issuesOf(await app.request(OUTCOME_URL('nothing'), { headers: BEARER }))).map((issue) => issue.path)).toEqual([['path', 'operationId']]);
  });

  it(`${MARK} the errors of the core come out translated: the agent 403, the doc 404, the moved base 409 and unchanged 422`, async () => {
    const failing = (error: DomainFailure) => create({ restoreDocVersion: () => Promise.reject(error) });

    const agent = await failing(new DomainFailure(forbidden())).app.request(...restore({ baseVersionId: BASE_ID }));
    const missing = await failing(new DomainFailure(notFound('doc'))).app.request(...restore({ baseVersionId: BASE_ID }));
    const moved = await failing(new DomainFailure(conflict('revision'))).app.request(...restore({ baseVersionId: BASE_ID }));
    const unchanged = await failing(new DomainFailure(validation([{ path: ['versionId'], code: 'unchanged' }]))).app.request(...restore({ baseVersionId: BASE_ID }));

    expect([agent.status, missing.status, moved.status]).toEqual([403, 404, 409]);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'doc' });
    expect(ErrorResponse.parse(await moved.json()).error.details).toEqual({ reason: 'revision' });
    expect(await issuesOf(unchanged)).toEqual([{ path: ['versionId'], code: 'unchanged' }]);
    const listMissing = await create({ listDocVersions: () => Promise.reject(new DomainFailure(notFound('doc'))) }).app.request(LIST_URL(), { headers: BEARER });
    expect(listMissing.status).toBe(404);
  });

  it(`${MARK} the MCP token gives 401, no credential 401 (403 on the restore), another workspace 404, and the session cookie opens them`, async () => {
    const { app, listDocVersions, restoreDocVersion } = create();

    const mcp = await app.request(LIST_URL(), { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const mcpRestore = await app.request(...restore({ baseVersionId: BASE_ID }, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY, 'Content-Type': 'application/json' }));
    const none = await app.request(LIST_URL());
    const other = await app.request(LIST_URL('DOC-1', OTHER_WORKSPACE_ID), { headers: BEARER });
    const cookie = await app.request(...restore({ baseVersionId: BASE_ID }, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY, 'Content-Type': 'application/json' }));

    expect([mcp.status, mcpRestore.status, none.status, other.status, cookie.status]).toEqual([401, 401, 401, 404, 200]);
    expect(listDocVersions).not.toHaveBeenCalled();
    expect(restoreDocVersion).toHaveBeenCalledTimes(1);
  });
});
