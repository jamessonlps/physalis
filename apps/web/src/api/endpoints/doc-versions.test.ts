import { describe, expect, it } from 'vitest';

import { createApiClient } from '../core/client';
import { fetchDocRestore, fetchDocVersion, fetchDocVersions, restoreDocVersion } from './doc-versions';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const VERSION = '019a0000-0000-7000-8000-000000009101';
const BASE = '019a0000-0000-7000-8000-000000009102';
const OPERATION = '019a0000-0000-7000-8000-000000009103';
const ACTOR = '019a0000-0000-7000-8000-000000009104';

function scripted(...responses: (Response | Error)[]) {
  const seen: { url: string; method: string; key: string | null; body: unknown }[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: init?.body ?? undefined,
      });
      const next = responses.shift();
      if (next instanceof Error) return Promise.reject(next);
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);

const ITEM = {
  id: VERSION,
  seq: 2,
  via: 'editor',
  authors: [{ id: ACTOR, name: 'Ana', kind: 'user' }],
  createdAt: '2026-11-30T10:00:00.000Z',
  updatedAt: '2026-11-30T10:05:00.000Z',
  summary: { added: 1, removed: 0, changed: 0 },
  origin: { kind: 'none' },
  current: false,
};

describe('[web-api:doc-versions-client] the four routes of the version history', () => {
  it('[web-api:doc-versions-client] the list pages by cursor; the version carries the comparison; the outcome is read by operation', async () => {
    const page = { items: [ITEM], nextCursor: 'c2', current: BASE };
    const version = { version: ITEM, contentMd: 'A.\n', blocks: [{ id: 'b1', markdown: 'A.' }], compare: 'current', comparedWith: BASE, hunks: [] };
    const outcome = { state: 'pending', errorCode: null, versionId: null, previousVersionId: null };
    const { api, seen } = scripted(json(page), json(page), json(version), json(outcome));

    expect(await fetchDocVersions(api, WS, 'DOC-4', null)).toEqual(page);
    await fetchDocVersions(api, WS, 'DOC-4', 'c2', new AbortController().signal);
    expect(await fetchDocVersion(api, WS, 'DOC-4', VERSION, 'current')).toEqual(version);
    expect(await fetchDocRestore(api, WS, 'DOC-4', OPERATION)).toEqual(outcome);
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET /api/workspaces/${WS}/docs/DOC-4/versions`,
      `GET /api/workspaces/${WS}/docs/DOC-4/versions?cursor=c2`,
      `GET /api/workspaces/${WS}/docs/DOC-4/versions/${VERSION}?compare=current`,
      `GET /api/workspaces/${WS}/docs/DOC-4/restores/${OPERATION}`,
    ]);
  });

  it('[web-api:doc-versions-client] the restore is a POST with the base, the passages and the Idempotency-Key', async () => {
    const { api, seen } = scripted(json({ kind: 'queued', operationId: OPERATION }));

    expect(await restoreDocVersion(api, WS, 'DOC-4', VERSION, { baseVersionId: BASE, hunks: ['c:0123456789abcdef'] })).toEqual({ ok: true, operationId: OPERATION });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/docs/DOC-4/versions/${VERSION}/restore`, method: 'POST' });
    expect(JSON.parse(String(seen[0]?.body))).toEqual({ baseVersionId: BASE, hunks: ['c:0123456789abcdef'] });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:doc-versions-client] the refusals: 409 is doc_changed, 422 unchanged, 404 not-found, the rest failed with the trace', async () => {
    const errors: unknown[] = [];
    const { api } = scripted(
      apiError(409, 'conflict', { reason: 'revision' }),
      apiError(422, 'validation', { issues: [{ path: ['versionId'], code: 'unchanged' }] }),
      apiError(404, 'not_found', { resource: 'doc' }),
      apiError(403, 'forbidden'),
      apiError(409, 'conflict', { reason: 'idempotency' }),
      new TypeError('network'),
    );
    const restore = () => restoreDocVersion(api, WS, 'DOC-4', VERSION, { baseVersionId: BASE }, (error) => errors.push(error));

    expect(await restore()).toEqual({ ok: false, reason: 'doc_changed' });
    expect(await restore()).toEqual({ ok: false, reason: 'unchanged' });
    expect(await restore()).toEqual({ ok: false, reason: 'not-found' });
    expect(await restore()).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await restore()).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await restore()).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(errors).toHaveLength(6);
  });

  it('[web-api:doc-versions-client] an error that is not of the API is a failure without trace, with or without the error callback', async () => {
    const api = {
      read: () => Promise.reject(new Error('x')),
      write: () => Promise.reject(new Error('outside the API')),
    };
    expect(await restoreDocVersion(api, WS, 'DOC-4', VERSION, { baseVersionId: BASE })).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});
