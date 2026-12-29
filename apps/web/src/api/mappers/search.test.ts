import { it, expect, describe } from 'vitest';
import { SearchPage, HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchHybridSearchPage, fetchPaletteSearch, PALETTE_SEARCH_LIMIT } from '../endpoints/search';
import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { nextHybridCursorOf, toHybridSearchView, searchQueryOf, toPaletteResults } from './search';
import type { TaskContext } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const GONE_LIST = '00000000-0000-4000-8000-0000000000c9';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';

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

  it('[web:search-paginated] the second page requests the cursor of the first, with the same text and the same limit', async () => {
    const urls: string[] = [];
    const first = hybrid([hit(1), hit(2)], 'cursor-of-page-2');
    const api = respondWith(EMPTY_PAGE, urls);

    await fetchHybridSearchPage(api, WS, 'café', nextHybridCursorOf(first));

    expect(urls).toEqual([`/api/workspaces/${WS}/search?q=caf%C3%A9&limit=20&cursor=cursor-of-page-2`]);
  });

  it('[web:search-paginated] the cursor is the page nextCursor, and the last page has no next one', () => {
    expect(nextHybridCursorOf(hybrid([hit(1)], 'abc'))).toBe('abc');
    expect(nextHybridCursorOf(hybrid([hit(1)]))).toBeNull();
  });

  it('[web:search-paginated] the pages join in the API order, and the task that appears again on a next page does not repeat', () => {
    const { items } = toHybridSearchView(
      [hybrid([hit(1), hit(2)], 'p2'), hybrid([hit(2, { title: 'Task 2 again' }), hit(3)], 'p3'), hybrid([hit(4)])],
      CONTEXT,
      HIERARCHY,
    );

    expect(items.map((item) => (item.kind === 'task' ? item.task.ref : item.id))).toEqual(['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4']);
    expect(items[1]?.kind === 'task' ? items[1].task.title : null).toBe('Task 2');
  });

  it('the searched text loses the spaces at the ends and is cut at the API maximum; only spaces is empty', () => {
    expect(searchQueryOf('  café  ')).toBe('café');
    expect(searchQueryOf('   ')).toBe('');
    expect(searchQueryOf('a'.repeat(250))).toBe('a'.repeat(200));
    expect(searchQueryOf(`${'a'.repeat(199)} b`)).toBe('a'.repeat(199));
  });
});

describe('command palette search', () => {
  it('[web:palette-search] the typed text becomes the search of a short page, without a cursor, with the text encoded', async () => {
    const urls: string[] = [];
    const api = respondWith({ items: [], nextCursor: null }, urls);

    await fetchPaletteSearch(api, WS, searchQueryOf('  meeting -coffee  '));

    expect(PALETTE_SEARCH_LIMIT).toBe(8);
    expect(urls).toEqual([`/api/workspaces/${WS}/search/tasks?q=meeting+-coffee&limit=8`]);
  });

  it('[web:palette-search] the result becomes the palette items, in the API order, with the ref, the title, the status through the list and the location', () => {
    const { tasks } = toPaletteResults(hybrid([hit(3, { statusId: DONE, statusGroup: 'closed' }), hit(1), hit(2, { listId: GONE_LIST })]), CONTEXT, HIERARCHY);

    expect(tasks).toEqual([
      { ref: 'TASK-3', title: 'Task 3', status: { id: DONE, name: 'Done', group: 'closed', color: 'green' }, location: 'Personal › Home' },
      { ref: 'TASK-1', title: 'Task 1', status: { id: TODO, name: 'To do', group: 'not-started', color: 'gray' }, location: 'Personal › Home' },
      { ref: 'TASK-2', title: 'Task 2', status: { id: TODO, name: 'Not started', group: 'not-started' }, location: '' },
    ]);
  });

  it('[web:palette-search] without results, the palette gets no item at all', () => {
    expect(toPaletteResults(hybrid([]), CONTEXT, HIERARCHY)).toEqual({ tasks: [], docs: [], degraded: false });
  });
});
