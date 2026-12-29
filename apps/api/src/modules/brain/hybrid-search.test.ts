import { DocSearchHit, ErrorResponse, notFound, SearchPage, validation, type SearchHit } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, SEARCH_HIT, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const SEARCH = `/workspaces/${WORKSPACE_ID}/search`;
const LIST_A = '019a0000-0000-7000-8000-000000003001';
const LIST_B = '019a0000-0000-7000-8000-000000003002';

const TASK_HIT: SearchHit = { ...SEARCH_HIT, kind: 'task', matched: ['lexical', 'semantic'], score: 0.0327 };
const DOC_HIT: SearchHit = DocSearchHit.parse({
  kind: 'doc',
  id: '019a0000-0000-7000-8000-000000004001',
  ref: 'DOC-3',
  title: 'Architecture',
  location: { kind: 'list', id: LIST_A },
  revision: 2,
  updatedAt: '2026-11-19T10:00:00.000Z',
  score: 0.0163,
  matched: ['semantic'],
  snippet: [{ text: 'The start of the body…', match: false }],
});

function create(search: Core['search']) {
  const spy = vi.fn<Core['search']>(search);
  return { ...createTestApp({ core: { search: spy } }), search: spy };
}

const empty: SearchPage = { items: [], nextCursor: null, degraded: false, layers: ['lexical'] };

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:hybrid-search] GET /workspaces/{id}/search', () => {
  it('[api:hybrid-search] returns tasks and docs with matched, degraded, layers and the nextCursor of the core', async () => {
    const page: SearchPage = { items: [TASK_HIT, DOC_HIT], nextCursor: 'next', degraded: true, layers: ['lexical'] };
    const { app } = create(() => Promise.resolve(page));
    const response = await app.request(`${SEARCH}?q=architecture`, { headers: BEARER });
    expect(response.status).toBe(200);
    expect(SearchPage.parse(await response.json())).toEqual(page);
  });

  it('[api:hybrid-search] passes to the core the term, limit, cursor, kinds, lists, groups and period, without a scope (the person)', async () => {
    const { app, search } = create(() => Promise.resolve(empty));
    const response = await app.request(
      `${SEARCH}?q=trip%20to%20M%C3%A1laga&limit=5&cursor=c1&kind=doc&kind=task&list=${LIST_A}&list=${LIST_B}&statusGroup=active&updatedFrom=2026-11-01T00:00:00Z&updatedTo=2026-11-09T00:00:00Z`,
      { headers: BEARER },
    );
    expect(response.status).toBe(200);
    expect(search).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') },
      {
        q: 'trip to Málaga',
        limit: 5,
        cursor: 'c1',
        kinds: ['doc', 'task'],
        listIds: [LIST_A, LIST_B],
        statusGroups: ['active'],
        updatedFrom: '2026-11-01T00:00:00Z',
        updatedTo: '2026-11-09T00:00:00Z',
      },
    );
    await app.request(`${SEARCH}?q=a`, { headers: BEARER });
    expect(search.mock.calls[1]?.[1]).toEqual({ q: 'a' });
    expect(search.mock.calls[1]).toHaveLength(2);
  });

  it('[api:hybrid-search] empty q, an unknown or too many repeated kinds, a list that is not an id, an inverted period, an empty limit and cursor: 422 without calling the core', async () => {
    const { app, search } = create(() => Promise.reject(new Error('should not be called')));
    const cases = new Map<string, string>([
      ['q=', 'q'],
      ['q=a&kind=chat', 'kind'],
      ['q=a&kind=task&kind=doc&kind=task', 'kind'],
      ['q=a&list=home', 'list'],
      ['q=a&statusGroup=done', 'statusGroup'],
      ['q=a&updatedFrom=2026-11-10T00:00:00Z&updatedTo=2026-11-09T00:00:00Z', 'updatedTo'],
      ['q=a&limit=51', 'limit'],
      ['q=a&cursor=', 'cursor'],
    ]);
    for (const [query, field] of cases) {
      const response = await app.request(`${SEARCH}?${query}`, { headers: BEARER });
      expect(response.status, query).toBe(422);
      expect((await errorOf(response)).details?.issues?.map((issue) => issue.path[1]), query).toContain(field);
    }
    expect(search).not.toHaveBeenCalled();
  });

  it('[api:hybrid-search] the domain errors of the core: an old cursor or one from another query is 422 on cursor, a list from another workspace is 404', async () => {
    for (const code of ['cursor_stale', 'cursor_query_mismatch', 'invalid_cursor']) {
      const { app } = create(() => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code }]))));
      const response = await app.request(`${SEARCH}?q=a&cursor=c1`, { headers: BEARER });
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details?.issues).toEqual([{ path: ['cursor'], code }]);
    }
    const { app } = create(() => Promise.reject(new DomainFailure(notFound('list'))));
    const response = await app.request(`${SEARCH}?q=a&list=${LIST_A}`, { headers: BEARER });
    expect(response.status).toBe(404);
  });

  it('[api:hybrid-search] without a session it is 401; the read with an Origin from outside gets no CORS header; a response outside the contract becomes 500', async () => {
    const { app, search } = create(() => Promise.resolve(empty));
    expect((await app.request(`${SEARCH}?q=a`)).status).toBe(401);
    const foreign = await app.request(`${SEARCH}?q=a`, { headers: { ...BEARER, Origin: 'https://outside.example' } });
    expect(foreign.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(search).toHaveBeenCalledTimes(1);

    const broken = create(() => Promise.resolve({ ...empty, layers: [] }));
    expect((await broken.app.request(`${SEARCH}?q=a`, { headers: BEARER })).status).toBe(500);
  });
});
