import { it, expect, describe } from 'vitest';
import { SearchPage, HierarchyOutput } from '@physalis/contracts';

import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { toHybridSearchView, toPaletteResults } from './search';
import type { TaskContext } from './tasks';

const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c2';
const GONE = '00000000-0000-4000-8000-0000000000c9';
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

const PAGE = (items: unknown[], extra: Record<string, unknown> = {}) =>
  SearchPage.parse({ items, nextCursor: null, degraded: false, layers: ['lexical', 'semantic'], ...extra });

const docAt = (n: number, overrides: Record<string, unknown> = {}) => ({
  ...DOC,
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
  ref: `DOC-${String(n)}`,
  title: `Doc ${String(n)}`,
  ...overrides,
});

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

describe('[web-api:hybrid-search] the hybrid search adapter', () => {

  it('[web-api:hybrid-search] the view joins tasks and docs in a single list, in the API order, with the layers of each item', () => {
    const view = toHybridSearchView([PAGE([TASK, DOC, docAt(5, { snippet: null })])], CONTEXT, HIERARCHY);

    expect(view.items.map((item) => (item.kind === 'task' ? item.task.ref : item.id))).toEqual(['TASK-1', 'DOC-4', 'DOC-5']);
    expect(view.items[0]).toMatchObject({ kind: 'task', task: { ref: 'TASK-1', title: 'Fix the gate' }, location: 'Personal › Home', snippet: TASK.snippet, matched: ['lexical', 'semantic'] });
    expect(view.items[1]).toEqual({ kind: 'doc', id: 'DOC-4', title: 'Home manual', location: 'Personal', snippet: DOC.snippet, matched: ['semantic'] });
    expect(view.items[2]).toMatchObject({ id: 'DOC-5', snippet: null });
    expect(view).toMatchObject({ degraded: false, nextCursor: null });
  });
});

describe('[web-api:search-web-items] the search items', () => {
  it('[web-api:search-web-items] task and doc stay in the API order (the exact ref first), with the doc as DOC-n and the location as "Space › Folder › List"', () => {
    const view = toHybridSearchView(
      [
        PAGE([
          docAt(9, { title: 'Exact ref', matched: ['lexical'] }),
          TASK,
          docAt(1, { location: { kind: 'list', id: LIST } }),
          docAt(2, { location: { kind: 'folder', id: FOLDER } }),
          docAt(3, { location: { kind: 'list', id: LIST_IN_FOLDER } }),
        ]),
      ],
      CONTEXT,
      HIERARCHY,
    );

    expect(view.items.map((item) => (item.kind === 'task' ? item.task.ref : item.id))).toEqual(['DOC-9', 'TASK-1', 'DOC-1', 'DOC-2', 'DOC-3']);
    expect(view.items.flatMap((item) => (item.kind === 'doc' ? [item.location] : []))).toEqual(['Personal', 'Personal › Home', 'Personal › Renovations', 'Personal › Renovations › Construction site']);
  });

  it('[web-api:search-web-items] the location that disappeared from the hierarchy becomes empty text, and the item stays in the list', () => {
    const view = toHybridSearchView([PAGE([docAt(7, { location: { kind: 'list', id: GONE } }), docAt(8, { location: { kind: 'space', id: GONE } })])], CONTEXT, HIERARCHY);

    expect(view.items.map((item) => (item.kind === 'doc' ? item.location : null))).toEqual(['', '']);
    expect(view.items).toHaveLength(2);
  });

  it('[web-api:search-web-items] the layers and the excerpt of each item arrive as the API sent them', () => {
    const view = toHybridSearchView(
      [PAGE([{ ...TASK, matched: ['semantic'], snippet: null }, docAt(1, { matched: ['lexical', 'semantic'], snippet: [{ text: 'a ', match: false }, { text: 'home', match: true }] })])],
      CONTEXT,
      HIERARCHY,
    );

    expect(view.items[0]).toMatchObject({ kind: 'task', matched: ['semantic'], snippet: null });
    expect(view.items[1]).toMatchObject({ kind: 'doc', matched: ['lexical', 'semantic'], snippet: [{ text: 'a ', match: false }, { text: 'home', match: true }] });
  });

  it('[web-api:search-web-items] the same type and id on a next page does not repeat (the first time counts), and a task and a doc with the same id are two items', () => {
    const sameId = docAt(6, { id: TASK.id });
    const view = toHybridSearchView(
      [PAGE([TASK, docAt(1)], { nextCursor: 'p2' }), PAGE([{ ...TASK, title: 'New title' }, docAt(1, { title: 'New title' }), docAt(2), sameId], { nextCursor: 'p3' })],
      CONTEXT,
      HIERARCHY,
    );

    expect(view.items.map((item) => (item.kind === 'task' ? item.task.ref : item.id))).toEqual(['TASK-1', 'DOC-1', 'DOC-2', 'DOC-6']);
    expect(view.items.map((item) => item.kind === 'task' ? item.task.title : item.title)).toEqual(['Fix the gate', 'Doc 1', 'Doc 2', 'Doc 6']);
    expect(view.nextCursor).toBe('p3');
  });

  it('[web-api:search-web-items] without pages, the view is empty and without a cursor', () => {
    expect(toHybridSearchView([], CONTEXT, HIERARCHY)).toEqual({ items: [], degraded: false, nextCursor: null });
  });
});

describe('[web-api:search-web-degraded] the search without the meaning layer', () => {
  it('[web-api:search-web-degraded] degraded is true if any page is, and stays so in the next ones', () => {
    const page = (degraded: boolean) => PAGE([], { degraded });

    expect(toHybridSearchView([page(false), page(false)], CONTEXT, HIERARCHY).degraded).toBe(false);
    expect(toHybridSearchView([page(true)], CONTEXT, HIERARCHY).degraded).toBe(true);
    expect(toHybridSearchView([page(false), page(true), page(false)], CONTEXT, HIERARCHY).degraded).toBe(true);
  });
});

function toHybridPalette(items: unknown[], extra: Record<string, unknown> = {}) {
  return toPaletteResults(PAGE(items, extra), CONTEXT, HIERARCHY);
}

describe('[web-api:search-web-no-detail] what the view does not carry', () => {
  it('[web-api:search-web-no-detail] the search view only has the expected fields, with the response full of layers', () => {
    const view = toHybridSearchView([PAGE([TASK, DOC], { layers: ['lexical', 'semantic'], nextCursor: 'c' })], CONTEXT, HIERARCHY);

    expect(Object.keys(view).sort()).toEqual(['degraded', 'items', 'nextCursor']);
    expect(Object.keys(view.items[0] ?? {}).sort()).toEqual(['kind', 'location', 'matched', 'snippet', 'statuses', 'task']);
    expect(Object.keys(view.items[1] ?? {}).sort()).toEqual(['id', 'kind', 'location', 'matched', 'snippet', 'title']);
    for (const key of keysOf(view)) expect(key).not.toMatch(/layers|provider|model|embedding|space|score/i);
  });

  it('[web-api:search-web-no-detail] the palette view only has tasks, docs and degraded', () => {
    const palette = toHybridPalette([TASK, DOC], { layers: ['lexical', 'semantic'] });

    expect(Object.keys(palette).sort()).toEqual(['degraded', 'docs', 'tasks']);
    expect(Object.keys(palette.docs[0] ?? {}).sort()).toEqual(['location', 'ref', 'title']);
    for (const key of keysOf(palette)) expect(key).not.toMatch(/layers|provider|model|embedding|space|score/i);
  });
});

describe('the docs location in the search uses the presenter path', () => {
  it('[web-api:activity-presenter] the doc shows "Space › Folder › List", and the location that disappeared from the hierarchy stays empty', () => {
    const view = toHybridSearchView([PAGE([docAt(1, { location: { kind: 'list', id: LIST_IN_FOLDER } }), docAt(2, { location: { kind: 'list', id: GONE } })])], CONTEXT, HIERARCHY);

    expect(view.items.flatMap((item) => (item.kind === 'doc' ? [item.location] : []))).toEqual(['Personal › Renovations › Construction site', '']);
  });
});
