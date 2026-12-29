import { it, expect, describe } from 'vitest';
import { ListArchivedDocsOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { restoreDoc, fetchArchivedDocsPage } from './archived-docs';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST = id(10);
const ME = id(30);

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: unknown;
}

function scripted(...responses: Response[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const body = init?.body;
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof body === 'string' ? JSON.parse(body) : undefined,
      });
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);
const invalid = (path: unknown[], code: string) => apiError(422, 'validation', { issues: [{ path, code }] });

const entry = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: id(100 + n),
  ref: `DOC-${String(n)}`,
  title: `Doc ${String(n)}`,
  location: { kind: 'list', id: LIST },
  archivedAt: '2026-11-15T09:30:00.000Z',
  archivedByActorId: ME,
  ...overrides,
});
const page = (items: unknown[], nextCursor: string | null = null, total = items.length) => ListArchivedDocsOutput.parse({ items, nextCursor, total });

describe('[web-api:restore-doc] restore archived doc', () => {
  it('[web-api:restore-doc] restore is a POST with no body, with Idempotency-Key, on the doc route by ref; returns the ref and the new revision', async () => {
    const { api, seen } = scripted(json({ id: id(101), ref: 'DOC-1', revision: 3 }));

    const result = await restoreDoc(api, WS, 'DOC-1');

    expect(result).toEqual({ ok: true, ref: 'DOC-1', revision: 3 });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/docs/DOC-1/restore`, method: 'POST', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:restore-doc] the refusals become the mock reasons: 404, not_archived and location_archived', async () => {
    const reasonOf = async (response: Response) => restoreDoc(scripted(response).api, WS, 'DOC-1');

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'doc' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(invalid(['doc'], 'not_archived'))).toEqual({ ok: false, reason: 'not-archived' });
    expect(await reasonOf(invalid(['doc'], 'location_archived'))).toEqual({ ok: false, reason: 'location-archived' });
  });

  it('[web-api:restore-doc] 409 for key, 403, unknown 422, 500 and a response outside the contract become failed with the traceId (or without it), never server text', async () => {
    const reasonOf = async (response: Response) => restoreDoc(scripted(response).api, WS, 'DOC-1');

    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(403, 'forbidden'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(invalid(['doc'], 'something_new'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(invalid(['doc'], 'invalid_locator'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(500, 'internal'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(json({ id: id(1), ref: 'DOC-1', revision: 1 }))).toEqual({ ok: false, reason: 'failed', traceId: null });
    const broken = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };
    expect(await restoreDoc(broken, WS, 'DOC-1')).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});

describe('[web-api:archived-docs-items] the list of archived docs', () => {
  it('[web-api:archived-docs-items] the page comes from a GET with the maximum limit, the trimmed search and the cursor; without search or cursor, only the limit', async () => {
    const body = page([entry(1)], 'next', 7);
    const { api, seen } = scripted(json(body), json(body), json(body));

    expect(await fetchArchivedDocsPage(api, WS)).toEqual(body);
    await fetchArchivedDocsPage(api, WS, { q: '  café  ', cursor: 'abc' });
    await fetchArchivedDocsPage(api, WS, { q: '   ', cursor: null });

    expect(seen.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/archived-docs?limit=100`,
      `/api/workspaces/${WS}/archived-docs?q=caf%C3%A9&cursor=abc&limit=100`,
      `/api/workspaces/${WS}/archived-docs?limit=100`,
    ]);
    expect(seen.every((call) => call.method === 'GET')).toBe(true);
  });
});
