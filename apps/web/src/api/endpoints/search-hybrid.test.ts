import { it, expect, describe } from 'vitest';
import { SearchPage, HierarchyOutput } from '@physalis/contracts';
import { NO_SEARCH_FILTERS } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { actorDirectory } from '../mappers/actors';
import { hierarchyIndex } from '../mappers/hierarchy';
import { toPaletteResults } from '../mappers/search';
import type { TaskContext } from '../mappers/tasks';
import { fetchHybridSearchPage, searchFilterParams, NO_SEARCH_FILTER_PARAMS, fetchPaletteResults, PALETTE_SEARCH_LIMIT } from './search';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c2';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const ME = '00000000-0000-4000-8000-0000000000f1';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Renovations',
          folders: [],
          lists: [{ id: LIST_IN_FOLDER, name: 'Construction site', openCount: 0, statuses: [{ id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true }], docs: [] }],
          docs: [],
        },
      ],
      lists: [{ id: LIST, name: 'Home', openCount: 1, statuses: [{ id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true }], docs: [] }],
      docs: [],
    },
  ],
});
const CONTEXT: TaskContext = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory([{ id: ME, kind: 'user', name: 'John Doe' }], ME) };

const TASK = {
  kind: 'task',
  id: '00000000-0000-4000-8000-000000000001',
  ref: 'TASK-1',
  title: 'Fix the gate',
  listId: LIST,
  statusId: TODO,
  parentTaskId: null,
  statusGroup: 'not_started',
  priority: 'high',
  taskType: 'task',
  startDate: null,
  dueDate: '2026-11-20',
  assigneeActorId: ME,
  estimateMinutes: null,
  revision: 3,
  updatedByActorId: ME,
  updatedAt: '2026-11-19T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
  score: 0.0327,
  matched: ['lexical', 'semantic'],
  snippet: [
    { text: 'o ', match: false },
    { text: 'gate', match: true },
  ],
};
const DOC = {
  kind: 'doc',
  id: '00000000-0000-4000-8000-000000000002',
  ref: 'DOC-4',
  title: 'Home manual',
  location: { kind: 'space', id: SPACE },
  revision: 2,
  updatedAt: '2026-11-18T12:00:00.000Z',
  score: 0.0161,
  matched: ['semantic'],
  snippet: [{ text: 'How to open the garage…', match: false }],
};

function respondWith(body: unknown, urls: string[] = []) {
  return createApiClient({
    fetch: (input) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    },
  });
}

const PAGE = (items: unknown[], extra: Record<string, unknown> = {}) =>
  SearchPage.parse({ items, nextCursor: null, degraded: false, layers: ['lexical', 'semantic'], ...extra });

const docAt = (n: number, overrides: Record<string, unknown> = {}) => ({
  ...DOC,
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
  ref: `DOC-${String(n)}`,
  title: `Doc ${String(n)}`,
  ...overrides,
});

describe('[web-api:hybrid-search] the hybrid search adapter', () => {
  it('[web-api:hybrid-search] requests GET /search with the text, the limit, the cursor, the kinds and the filters, and validates the page', async () => {
    const urls: string[] = [];
    const body = { items: [TASK, DOC], nextCursor: 'c2', degraded: true, layers: ['lexical'] };
    const page = await fetchHybridSearchPage(respondWith(body, urls), WS, 'gate', 'c1', {
      kinds: ['task', 'doc'],
      listIds: [LIST],
      statusGroups: ['active'],
      updatedFrom: '2026-11-01T03:00:00.000Z',
      updatedTo: null,
    });
    expect(page).toEqual(SearchPage.parse(body));
    const query = new URL(urls[0] ?? '', 'http://x');
    expect(query.pathname).toBe(`/api/workspaces/${WS}/search`);
    expect([...query.searchParams.entries()]).toEqual([
      ['q', 'gate'],
      ['limit', '20'],
      ['cursor', 'c1'],
      ['kind', 'task'],
      ['kind', 'doc'],
      ['list', LIST],
      ['statusGroup', 'active'],
      ['updatedFrom', '2026-11-01T03:00:00.000Z'],
    ]);

    const plain: string[] = [];
    await fetchHybridSearchPage(respondWith({ items: [], nextCursor: null, degraded: false, layers: ['lexical'] }, plain), WS, 'home', null);
    expect(plain).toEqual([`/api/workspaces/${WS}/search?q=home&limit=20`]);
    await expect(fetchHybridSearchPage(respondWith({ items: [], nextCursor: null }), WS, 'home', null)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});

describe('[web-api:search-web-type] the "Search" type', () => {
  it('[web-api:search-web-type] all, tasks and docs become [], [task] and [doc] in the parameters', () => {
    expect(searchFilterParams(NO_SEARCH_FILTERS, '2026-11-10').kinds).toEqual([]);
    expect(searchFilterParams({ ...NO_SEARCH_FILTERS, kind: 'task' }, '2026-11-10').kinds).toEqual(['task']);
    expect(searchFilterParams({ ...NO_SEARCH_FILTERS, kind: 'doc' }, '2026-11-10').kinds).toEqual(['doc']);
    expect(NO_SEARCH_FILTER_PARAMS.kinds).toEqual([]);
  });

  it('[web-api:search-web-type] the request carries kind repeated, no cursor on the first page and the nextCursor on the next one', async () => {
    const urls: string[] = [];
    const empty = { items: [], nextCursor: 'next', degraded: false, layers: ['lexical'] };
    const first = await fetchHybridSearchPage(respondWith(empty, urls), WS, 'home', null, { ...NO_SEARCH_FILTER_PARAMS, kinds: ['task', 'doc'] });
    await fetchHybridSearchPage(respondWith(empty, urls), WS, 'home', first.nextCursor, { ...NO_SEARCH_FILTER_PARAMS, kinds: ['doc'] });

    expect(urls).toEqual([`/api/workspaces/${WS}/search?q=home&limit=20&kind=task&kind=doc`, `/api/workspaces/${WS}/search?q=home&limit=20&cursor=next&kind=doc`]);
  });
});

describe('[web-api:search-web-degraded] the search without the meaning layer', () => {

  it('[web-api:search-web-degraded] a response outside the contract does not reach the screen: an item of unknown type, without degraded or without layers', async () => {
    const bodies = [
      { items: [{ ...DOC, kind: 'chat' }], nextCursor: null, degraded: false, layers: ['lexical'] },
      { items: [], nextCursor: null, layers: ['lexical'] },
      { items: [], nextCursor: null, degraded: true, layers: [] },
      { items: [{ ...DOC, matched: ['fuzzy'] }], nextCursor: null, degraded: false, layers: ['lexical'] },
    ];

    for (const body of bodies) {
      await expect(fetchHybridSearchPage(respondWith(body), WS, 'home', null)).rejects.toMatchObject({ kind: 'invalid-response' });
    }
  });
});

describe('[web-api:search-web-palette] the palette search', () => {
  it('[web-api:search-web-palette] requests limit 8 on GET /search, without cursor, without type and without filter', async () => {
    const urls: string[] = [];

    await fetchPaletteResults(respondWith({ items: [], nextCursor: null, degraded: false, layers: ['lexical'] }, urls), WS, 'home');

    expect(PALETTE_SEARCH_LIMIT).toBe(8);
    expect(urls).toEqual([`/api/workspaces/${WS}/search?q=home&limit=8`]);
  });

  it('[web-api:search-web-palette] separates tasks and docs, each group in the API order, and passes degraded', () => {
    const result = toHybridPalette([docAt(2), TASK, docAt(1, { location: { kind: 'list', id: LIST } }), { ...TASK, id: '00000000-0000-4000-8000-000000000009', ref: 'TASK-9', title: 'Other' }], { degraded: true });

    expect(result.tasks.map((task) => task.ref)).toEqual(['TASK-1', 'TASK-9']);
    expect(result.tasks[0]).toMatchObject({ title: 'Fix the gate', location: 'Personal › Home', status: { id: TODO } });
    expect(result.docs).toEqual([
      { ref: 'DOC-2', title: 'Doc 2', location: 'Personal' },
      { ref: 'DOC-1', title: 'Doc 1', location: 'Personal › Home' },
    ]);
    expect(result.degraded).toBe(true);
  });

  it('[web-api:search-web-palette] with no result there is no item, and the palette does not inherit the layer badge', () => {
    expect(toHybridPalette([])).toEqual({ tasks: [], docs: [], degraded: false });
    expect(Object.keys(toHybridPalette([TASK, DOC]).tasks[0] ?? {}).sort()).toEqual(['location', 'ref', 'status', 'title']);
  });
});

function toHybridPalette(items: unknown[], extra: Record<string, unknown> = {}) {
  return toPaletteResults(PAGE(items, extra), CONTEXT, HIERARCHY);
}
