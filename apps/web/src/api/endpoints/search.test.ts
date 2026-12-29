import { it, expect, describe } from 'vitest';
import { NO_SEARCH_FILTERS, type SearchFilters, type SearchResult } from '@physalis/ui';
import { SearchPage, HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { actorDirectory } from '../mappers/actors';
import { hierarchyIndex } from '../mappers/hierarchy';
import { toHybridSearchView } from '../mappers/search';
import type { TaskContext } from '../mappers/tasks';
import { fetchHybridSearchPage, fetchPaletteSearch, fetchPaletteResults, NO_SEARCH_FILTER_PARAMS, searchFilterParams, searchPeriodBounds } from './search';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const GONE_LIST = '00000000-0000-4000-8000-0000000000c9';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';
const GONE_ACTOR = '00000000-0000-4000-8000-0000000000f9';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 1,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const CONTEXT: TaskContext = {
  index: hierarchyIndex(HIERARCHY),
  actors: actorDirectory(
    [
      { id: ME, kind: 'user', name: 'John Doe' },
      { id: CODEX, kind: 'agent', name: 'Codex' },
    ],
    ME,
  ),
};

function hit(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: LIST,
    statusId: TODO,
    parentTaskId: null,
    statusGroup: 'not_started',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    revision: 1,
    updatedByActorId: CODEX,
    updatedAt: '2026-11-09T12:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    score: 0.5,
    snippet: null,
    ...overrides,
  };
}

function hybrid(items: unknown[], nextCursor: string | null = null, degraded = false): SearchPage {
  return SearchPage.parse({ items: items.map((item) => ({ kind: 'task', matched: ['lexical'], ...(typeof item === 'object' ? item : {}) })), nextCursor, degraded, layers: ['lexical'] });
}

function results(...items: unknown[]): SearchResult[] {
  return toHybridSearchView([hybrid(items)], CONTEXT, HIERARCHY).items.flatMap((item) => (item.kind === 'task' ? [item] : []));
}

const EMPTY_PAGE = { items: [], nextCursor: null, degraded: false, layers: ['lexical'] };

function respondWith(body: unknown, urls: string[] = []) {
  return createApiClient({
    fetch: (input) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    },
  });
}

describe('search', () => {
  it('requests GET /search with the text, the default limit and no cursor on the first page, and the text goes encoded', async () => {
    const urls: string[] = [];
    const api = respondWith(EMPTY_PAGE, urls);

    const result = await fetchHybridSearchPage(api, WS, 'meeting "plan B" -café', null);

    expect(result.items).toEqual([]);
    expect(urls).toEqual([`/api/workspaces/${WS}/search?q=meeting+%22plan+B%22+-caf%C3%A9&limit=20`]);
  });

  it('a response outside the contract does not reach the screen', async () => {
    const api = respondWith({ ...EMPTY_PAGE, items: [{ ref: 'TASK-1' }] });

    await expect(fetchHybridSearchPage(api, WS, 'home', null)).rejects.toMatchObject({ kind: 'invalid-response' });
    await expect(fetchHybridSearchPage(api, WS, 'home', null)).rejects.toBeInstanceOf(ApiError);
  });

  it('a response without the task fields, without the nextCursor or without the degraded flag also does not reach the screen', async () => {
    const missingFields = respondWith({ ...EMPTY_PAGE, items: [{ kind: 'task', matched: ['lexical'], ...hit(1), priority: undefined }] });
    const missingCursor = respondWith({ items: [], degraded: false, layers: ['lexical'] });
    const missingDegraded = respondWith({ items: [], nextCursor: null, layers: ['lexical'] });

    await expect(fetchHybridSearchPage(missingFields, WS, 'home', null)).rejects.toMatchObject({ kind: 'invalid-response' });
    await expect(fetchHybridSearchPage(missingCursor, WS, 'home', null)).rejects.toMatchObject({ kind: 'invalid-response' });
    await expect(fetchHybridSearchPage(missingDegraded, WS, 'home', null)).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('[web:search-with-fields] the result becomes the row with the real priority, type, dates, estimate, assignee and revision', () => {
    const [result] = results(
      hit(7, {
        statusId: DONE,
        statusGroup: 'closed',
        priority: 'urgent',
        taskType: 'bug',
        startDate: '2026-11-03',
        dueDate: '2026-11-12',
        assigneeActorId: ME,
        estimateMinutes: 90,
        revision: 4,
        updatedAt: '2026-11-09T15:30:00.000Z',
        subtasks: { total: 3, closed: 2 },
      }),
    );

    expect(result?.task).toMatchObject({
      id: hit(7).id,
      ref: 'TASK-7',
      title: 'Task 7',
      status: { id: DONE, name: 'Done', group: 'closed', color: 'green' },
      priority: 'urgent',
      type: 'bug',
      startDate: '2026-11-03',
      dueDate: '2026-11-12',
      estimateMinutes: 90,
      assignee: { id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true },
      revision: 4,
      updatedAt: '2026-11-09T15:30:00.000Z',
      subtasks: { total: 3, closed: 2 },
    });
  });

  it('[web-api:summary-with-tags] the search result carries the task tags, in the order the API returns them', () => {
    const tags = [
      { id: '00000000-0000-4000-8000-000000000a02', name: 'ui', color: 'pink' },
      { id: '00000000-0000-4000-8000-000000000a01', name: 'backend', color: 'blue' },
    ];

    const [tagged, plain] = results(hit(1, { tags }), hit(2));

    expect(tagged?.task.tags).toEqual(tags);
    expect(plain?.task.tags).toEqual([]);
  });

  it('[web-api:summary-with-checklist] the search result carries the checklist progress, and the task without a checklist carries 0/0', () => {
    const [checked, plain] = results(hit(1, { checklist: { total: 4, closed: 1 } }), hit(2));

    expect(checked?.task.checklist).toEqual({ total: 4, closed: 1 });
    expect(plain?.task.checklist).toEqual({ total: 0, closed: 0 });
  });

  it('[web:search-with-fields] without priority and without assignee in the API, the row stays without priority and without assignee, with the result revision', () => {
    const [result] = results(hit(1, { revision: 9 }));

    expect(result?.task).toMatchObject({ priority: 'none', type: 'task', startDate: null, dueDate: null, assignee: null, estimateMinutes: null, revision: 9 });
  });

  it('[web:search-with-fields] editing from the row starts from the result revision, which is the one the API sent', () => {
    const [first, second] = results(hit(1, { revision: 3 }), hit(2, { revision: 12 }));

    expect([first?.task.revision, second?.task.revision]).toEqual([3, 12]);
  });

  it('[web:search-with-fields] an assignee the workspace no longer lists has no invented name', () => {
    const [result] = results(hit(1, { assigneeActorId: GONE_ACTOR }));

    expect(result?.task.assignee).toMatchObject({ id: GONE_ACTOR, name: 'Unknown actor' });
  });

  it('[web:search-paginated] a cursor from another term or an invented one is refused as an invalid field, without a result', async () => {
    const refused = (code: string) =>
      createApiClient({
        fetch: () =>
          Promise.resolve(
            new Response(JSON.stringify({ error: { code: 'validation', message: 'x', traceId: '4bf92f3577b34da6a3ce929d0e0e4736', details: { issues: [{ path: ['cursor'], code }] } } }), { status: 422 }),
          ),
      });

    for (const code of ['cursor_query_mismatch', 'invalid_cursor']) {
      await expect(fetchHybridSearchPage(refused(code), WS, 'café', 'cursor-from-another-term')).rejects.toMatchObject({
        kind: 'validation',
        issues: [{ path: ['cursor'], code }],
      });
    }
  });

  it('[web:adapt-search-with-excerpt] each part of the excerpt reaches the screen in order, with the term marked and the text as the API sent it', () => {
    const snippet = [
      { text: '…buy ', match: false },
      { text: 'café', match: true },
      { text: ' to bring to the Monday meeting…', match: false },
    ];

    const [result] = results(hit(1, { snippet }));

    expect(result?.snippet).toEqual(snippet);
  });

  it('[web:adapt-search-with-excerpt] a result without an excerpt (the term only matched the title or the ref) keeps snippet null, and an excerpt with a single part is kept', () => {
    const found = results(hit(1), hit(2, { snippet: [{ text: 'just this', match: false }] }), hit(3, { snippet: [{ text: 'café', match: true }] }));

    expect(found.map((result) => result.snippet)).toEqual([null, [{ text: 'just this', match: false }], [{ text: 'café', match: true }]]);
  });

  it('[web:adapt-search-with-excerpt] the result carries the location and the list statuses, and the status through the hierarchy', () => {
    const [found, orphan] = results(hit(1, { statusId: DONE, statusGroup: 'closed' }), hit(2, { listId: GONE_LIST }));

    expect(found?.task).toMatchObject({ id: hit(1).id, ref: 'TASK-1', title: 'Task 1', status: { id: DONE, name: 'Done', group: 'closed', color: 'green' } });
    expect(found?.location).toBe('Personal › Home');
    expect(found?.statuses.map((status) => status.name)).toEqual(['To do', 'Done']);
    expect(orphan?.location).toBe('');
    expect(orphan?.statuses).toEqual([]);
    expect(orphan?.task.status).toEqual({ id: TODO, name: 'Not started', group: 'not-started' });
  });

  it('the last editor comes from the actors directory; without the field or with an actor the workspace no longer lists, it has no invented name', () => {
    const [byAgent, byMe, unknown, none] = results(hit(1), hit(2, { updatedByActorId: ME }), hit(3, { updatedByActorId: GONE_ACTOR }), hit(4, { updatedByActorId: null }));

    expect(byAgent?.task.updatedBy).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(byMe?.task.updatedBy).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(unknown?.task.updatedBy).toMatchObject({ id: GONE_ACTOR, name: 'Unknown actor' });
    expect(none?.task.updatedBy).toMatchObject({ id: '', name: 'Unknown actor' });
  });

  it('the result order is the API order (the exact ref first)', () => {
    const found = results(hit(3), hit(1), hit(2));

    expect(found.map((result) => result.task.ref)).toEqual(['TASK-3', 'TASK-1', 'TASK-2']);
  });
});

describe('command palette search', () => {

  it('[web:palette-search] a response outside the contract does not reach the palette', async () => {
    const api = respondWith({ items: [{ ref: 'TASK-1' }], nextCursor: null });

    await expect(fetchPaletteSearch(api, WS, 'home')).rejects.toMatchObject({ kind: 'invalid-response' });
    await expect(fetchPaletteResults(respondWith({ ...EMPTY_PAGE, items: [{ ref: 'TASK-1' }] }), WS, 'home')).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});

describe('[web-api:search-filters] the search filters on the API', () => {
  const LIST_B = '00000000-0000-4000-8000-0000000000c2';

  it('[web-api:search-filters] the function builds the query with the lists, the status groups and the period repeating the name, and validates the response', async () => {
    const urls: string[] = [];
    const api = respondWith(EMPTY_PAGE, urls);

    const result = await fetchHybridSearchPage(api, WS, 'home', 'cursor-2', {
      kinds: [],
      listIds: [LIST, LIST_B],
      statusGroups: ['not_started', 'closed'],
      updatedFrom: '2026-11-09T03:00:00.000Z',
      updatedTo: '2026-11-10T02:59:59.999Z',
    });

    expect(result.items).toEqual([]);
    const query = new URL(urls[0] ?? '', 'http://x').searchParams;
    expect(query.getAll('list')).toEqual([LIST, LIST_B]);
    expect(query.getAll('statusGroup')).toEqual(['not_started', 'closed']);
    expect(query.get('updatedFrom')).toBe('2026-11-09T03:00:00.000Z');
    expect(query.get('updatedTo')).toBe('2026-11-10T02:59:59.999Z');
    expect(query.get('q')).toBe('home');
    expect(query.get('cursor')).toBe('cursor-2');
    expect(query.get('limit')).toBe('20');
  });

  it('[web-api:search-filters] without filters, the query carries no filter parameter', async () => {
    const urls: string[] = [];

    await fetchHybridSearchPage(respondWith(EMPTY_PAGE, urls), WS, 'home', null, NO_SEARCH_FILTER_PARAMS);
    await fetchHybridSearchPage(respondWith(EMPTY_PAGE, urls), WS, 'home', null);

    expect(urls).toEqual([`/api/workspaces/${WS}/search?q=home&limit=20`, `/api/workspaces/${WS}/search?q=home&limit=20`]);
  });

  it('[web-api:search-filters] a response outside the contract, with filters, also does not reach the screen', async () => {
    const api = respondWith({ ...EMPTY_PAGE, items: [{ ref: 'TASK-1' }] });

    await expect(fetchHybridSearchPage(api, WS, 'home', null, { ...NO_SEARCH_FILTER_PARAMS, listIds: [LIST] })).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:search-filters] the bar filters become the API filters: groups with the API name, lists and groups in fixed order and without repetition', () => {
    const filters: SearchFilters = { kind: 'all', listIds: [LIST_B, LIST, LIST_B], statusGroups: ['closed', 'not-started', 'closed'], period: { kind: 'any' } };

    expect(searchFilterParams(filters, '2026-11-10')).toEqual({ kinds: [], listIds: [LIST, LIST_B], statusGroups: ['not_started', 'closed'], updatedFrom: null, updatedTo: null });
    expect(searchFilterParams(NO_SEARCH_FILTERS, '2026-11-10')).toEqual(NO_SEARCH_FILTER_PARAMS);
  });

  it('[web-api:search-filters] today and the last N days start at midnight of the day, in the person time zone, and have no end', () => {
    const midnight = (iso: string) => new Date(`${iso}T00:00:00`).toISOString();

    expect(searchPeriodBounds({ kind: 'any' }, '2026-11-10')).toEqual({ from: null, to: null });
    expect(searchPeriodBounds({ kind: 'today' }, '2026-11-10')).toEqual({ from: midnight('2026-11-10'), to: null });
    expect(searchPeriodBounds({ kind: 'last-7-days' }, '2026-11-10')).toEqual({ from: midnight('2026-11-04'), to: null });
    expect(searchPeriodBounds({ kind: 'last-30-days' }, '2026-11-10')).toEqual({ from: midnight('2026-10-12'), to: null });
  });

  it('[web-api:search-filters] the custom period goes from the start of the start day to the last millisecond of the end day, and each end may be missing', () => {
    const from = new Date('2026-11-01T00:00:00').toISOString();
    const to = new Date('2026-11-03T23:59:59.999').toISOString();

    expect(searchPeriodBounds({ kind: 'custom', from: '2026-11-01', to: '2026-11-03' }, '2026-11-10')).toEqual({ from, to });
    expect(searchPeriodBounds({ kind: 'custom', from: '2026-11-01', to: null }, '2026-11-10')).toEqual({ from, to: null });
    expect(searchPeriodBounds({ kind: 'custom', from: null, to: '2026-11-03' }, '2026-11-10')).toEqual({ from: null, to });
    expect(searchPeriodBounds({ kind: 'custom', from: null, to: null }, '2026-11-10')).toEqual({ from: null, to: null });
    expect(searchFilterParams({ ...NO_SEARCH_FILTERS, period: { kind: 'custom', from: '2026-11-01', to: '2026-11-03' } }, '2026-11-10')).toMatchObject({ updatedFrom: from, updatedTo: to });
    expect(from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});
