import { ErrorResponse, notFound, SearchTasksPage, validation, type TaskSearchResult } from '@physalis/contracts';
import { DomainFailure, encodeCursor, normalizeSearchInput, SearchCursorKey, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, SEARCH_HIT, WORKSPACE_ID, brokenSearchHit, createTestApp } from '../../../test-kit/fake-core.ts';

const SEARCH = `/workspaces/${WORKSPACE_ID}/search/tasks`;

const RICH_HIT: TaskSearchResult = {
  ...SEARCH_HIT,
  statusGroup: 'active',
  priority: 'urgent',
  taskType: 'bug',
  startDate: '2026-11-02',
  dueDate: '2026-11-20',
  assigneeActorId: ACTOR_ID,
  estimateMinutes: 90,
  revision: 4,
  updatedAt: '2026-11-08T09:30:00.000Z',
  subtasks: { total: 3, closed: 1 },
  tags: [],
  checklist: { total: 5, closed: 2 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
  score: 0.25,
  snippet: [
    { text: 'Check the ', match: false },
    { text: 'version', match: true },
    { text: '.', match: false },
  ],
};

function create(searchTasks: Core['searchTasks']) {
  const spy = vi.fn<Core['searchTasks']>(searchTasks);
  return { ...createTestApp({ core: { searchTasks: spy } }), searchTasks: spy };
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:full-search-and-pagination] GET /search/tasks', () => {
  it('[api:full-search-and-pagination] returns the summary fields of each task, the snippet and the nextCursor of the core', async () => {
    const page: SearchTasksPage = { items: [RICH_HIT, { ...SEARCH_HIT, snippet: null }], nextCursor: 'next' };
    const { app } = create(() => Promise.resolve(page));

    const response = await app.request(`${SEARCH}?q=review`, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(SearchTasksPage.parse(await response.json())).toEqual(page);
  });

  it('[api:full-search-and-pagination] the last page carries a null nextCursor', async () => {
    const { app } = create(() => Promise.resolve({ items: [RICH_HIT], nextCursor: null }));

    const body = SearchTasksPage.parse(await (await app.request(`${SEARCH}?q=review`, { headers: BEARER })).json());

    expect(body.nextCursor).toBeNull();
    expect(body.items).toHaveLength(1);
  });

  it('[api:full-search-and-pagination] passes to the core the term, the limit and the cursor of the previous page, with the workspace context', async () => {
    const { app, searchTasks } = create(() => Promise.resolve({ items: [], nextCursor: null }));

    const response = await app.request(`${SEARCH}?q=trip%20to%20M%C3%A1laga&limit=5&cursor=abc_DEF-123`, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(searchTasks).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') },
      { q: 'trip to Málaga', limit: 5, cursor: 'abc_DEF-123' },
    );
  });

  it('[api:full-search-and-pagination] only the cursor, only the limit or neither: each one reaches the core without what was missing', async () => {
    const { app, searchTasks } = create(() => Promise.resolve({ items: [], nextCursor: null }));

    await app.request(`${SEARCH}?q=a&cursor=c1`, { headers: BEARER });
    await app.request(`${SEARCH}?q=a&limit=2`, { headers: BEARER });
    await app.request(`${SEARCH}?q=a`, { headers: BEARER });

    expect(searchTasks.mock.calls.map((call) => call[1])).toEqual([{ q: 'a', cursor: 'c1' }, { q: 'a', limit: 2 }, { q: 'a' }]);
  });

  it('[api:full-search-and-pagination] empty cursor, limit outside 1 to 50 and empty term are 422 on the field, without calling the core', async () => {
    const { app, searchTasks } = create(() => Promise.reject(new Error('should not be called')));

    const paths = new Map<string, string>([
      ['q=a&cursor=', 'cursor'],
      ['q=a&limit=0', 'limit'],
      ['q=a&limit=51', 'limit'],
      ['q=', 'q'],
    ]);
    for (const [query, field] of paths) {
      const response = await app.request(`${SEARCH}?${query}`, { headers: BEARER });
      expect(response.status, query).toBe(422);
      expect((await errorOf(response)).details?.issues?.map((issue) => issue.path)).toEqual([['query', field]]);
    }
    expect(searchTasks).not.toHaveBeenCalled();
  });

  it('[api:full-search-and-pagination] a cursor the core refuses gives 422 on cursor', async () => {
    const { app } = create(() => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'invalid_cursor' }]))));

    const response = await app.request(`${SEARCH}?q=a&cursor=garbage`, { headers: BEARER });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
  });

  it('[api:full-search-and-pagination] a result from the core missing some summary field, or without the nextCursor, does not go out: it becomes 500 in the error format', async () => {
    for (const hit of [brokenSearchHit({ priority: undefined }), brokenSearchHit({ statusGroup: undefined }), brokenSearchHit({ subtasks: undefined }), brokenSearchHit({ updatedAt: 'yesterday' })]) {
      const { app } = create(() => Promise.resolve({ items: [hit], nextCursor: null }));

      const response = await app.request(`${SEARCH}?q=review`, { headers: BEARER });

      expect(response.status).toBe(500);
      expect((await errorOf(response)).code).toBe('internal');
    }
  });
});

const LIST_A = '3f2c8a52-7d4e-4c3b-9b1a-0d6a5e8f1c22';
const LIST_B = '9a7e1c44-2b6f-4d0e-8c35-5f1b7d2a6e90';

describe('[api:search-filters] search filters', () => {
  it('[api:search-filters] passes to the core the lists, the status groups and the period, repeatable and in ISO instants', async () => {
    const { app, searchTasks } = create(() => Promise.resolve({ items: [], nextCursor: null }));

    const response = await app.request(
      `${SEARCH}?q=home&list=${LIST_A}&list=${LIST_B}&statusGroup=active&statusGroup=closed&updatedFrom=2026-11-09T03:00:00.000Z&updatedTo=2026-11-10T02:59:59.999Z`,
      { headers: BEARER },
    );

    expect(response.status).toBe(200);
    expect(searchTasks.mock.calls.map((call) => call[1])).toEqual([
      {
        q: 'home',
        listIds: [LIST_A, LIST_B],
        statusGroups: ['active', 'closed'],
        updatedFrom: '2026-11-09T03:00:00.000Z',
        updatedTo: '2026-11-10T02:59:59.999Z',
      },
    ]);
  });

  it('[api:search-filters] one value of each, or just one end of the period: each filter reaches the core without the ones that were missing', async () => {
    const { app, searchTasks } = create(() => Promise.resolve({ items: [], nextCursor: null }));

    await app.request(`${SEARCH}?q=a&list=${LIST_A}`, { headers: BEARER });
    await app.request(`${SEARCH}?q=a&statusGroup=not_started`, { headers: BEARER });
    await app.request(`${SEARCH}?q=a&updatedFrom=2026-11-09T00:00:00Z`, { headers: BEARER });
    await app.request(`${SEARCH}?q=a&updatedTo=2026-11-09T00:00:00Z`, { headers: BEARER });

    expect(searchTasks.mock.calls.map((call) => call[1])).toEqual([
      { q: 'a', listIds: [LIST_A] },
      { q: 'a', statusGroups: ['not_started'] },
      { q: 'a', updatedFrom: '2026-11-09T00:00:00Z' },
      { q: 'a', updatedTo: '2026-11-09T00:00:00Z' },
    ]);
  });

  it('[api:search-filters] an inverted period is 422 on updatedTo, without calling the core', async () => {
    const { app, searchTasks } = create(() => Promise.reject(new Error('should not be called')));

    const response = await app.request(`${SEARCH}?q=a&updatedFrom=2026-11-10T00:00:00Z&updatedTo=2026-11-09T00:00:00Z`, { headers: BEARER });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues?.map((issue) => issue.path)).toEqual([['query', 'updatedTo']]);
    expect(searchTasks).not.toHaveBeenCalled();
  });

  it('[api:search-filters] a list that is not an id, an unknown group, a date without time and more lists than the limit are 422 on the field, without calling the core', async () => {
    const { app, searchTasks } = create(() => Promise.reject(new Error('should not be called')));
    const tooMany = Array.from({ length: 51 }, () => `list=${LIST_A}`).join('&');

    const cases = new Map<string, string>([
      ['q=a&list=home', 'list'],
      ['q=a&statusGroup=done', 'statusGroup'],
      ['q=a&updatedFrom=2026-11-09', 'updatedFrom'],
      ['q=a&updatedTo=yesterday', 'updatedTo'],
      [`q=a&${tooMany}`, 'list'],
      ['q=a&statusGroup=active&statusGroup=closed&statusGroup=active&statusGroup=closed', 'statusGroup'],
    ]);
    for (const [query, field] of cases) {
      const response = await app.request(`${SEARCH}?${query}`, { headers: BEARER });
      expect(response.status, query).toBe(422);
      expect((await errorOf(response)).details?.issues?.map((issue) => issue.path[1]), query).toContain(field);
    }
    expect(searchTasks).not.toHaveBeenCalled();
  });

  it('[api:search-filters] a list from another workspace (or one that does not exist) is 404 from the core, without saying which', async () => {
    const { app } = create(() => Promise.reject(new DomainFailure(notFound('list'))));

    const response = await app.request(`${SEARCH}?q=a&list=${LIST_A}`, { headers: BEARER });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('not_found');
  });
});

describe('[api:search-filters-cursor] cursor bound to the filters', () => {
  const strict: Core['searchTasks'] = (_ctx, input) => {
    normalizeSearchInput(input);
    return Promise.resolve({ items: [], nextCursor: null });
  };
  const KEY = SearchCursorKey.parse({ x: false, r: '0.5', id: '019a0000-0000-7000-8000-000000001201' });

  it('[api:search-filters-cursor] a cursor from one query is valid for the same filters and gives 422 cursor_query_mismatch with others', async () => {
    const { app } = create(strict);
    const cursor = encodeCursor(normalizeSearchInput({ q: 'home', listIds: [LIST_A], statusGroups: ['active'] }).queryHash, KEY);

    const same = await app.request(`${SEARCH}?q=home&statusGroup=active&list=${LIST_A}&cursor=${cursor}`, { headers: BEARER });
    expect(same.status).toBe(200);

    for (const other of [`list=${LIST_B}&statusGroup=active`, `list=${LIST_A}`, `statusGroup=active`, `list=${LIST_A}&statusGroup=active&updatedFrom=2026-11-09T00:00:00Z`]) {
      const response = await app.request(`${SEARCH}?q=home&${other}&cursor=${cursor}`, { headers: BEARER });
      expect(response.status, other).toBe(422);
      expect((await errorOf(response)).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    }
  });
});
