import { describe, expect, it } from 'vitest';
import {
  DocSearchHit,
  SEARCH_KINDS,
  SEARCH_LAYERS,
  SearchHit,
  SearchInput,
  SearchPage,
  SearchTasksInput,
  SearchTasksPage,
  SearchToolInput,
  SearchToolOutput,
  TaskSearchHit,
  TaskSearchResult,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000000001';
const LIST = '019a0000-0000-7000-8000-000000001100';
const TRACE_ID = '0123456789abcdef0123456789abcdef';
const AT = '2026-11-19T12:00:00.000Z';

const task = {
  id: ID,
  ref: 'TASK-1',
  title: 'Script',
  listId: LIST,
  statusId: ID,
  parentTaskId: null,
  statusGroup: 'active',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  revision: 1,
  updatedByActorId: null,
  updatedAt: AT,
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
  score: 0.03,
  snippet: null,
};

const doc = {
  kind: 'doc',
  id: ID,
  ref: 'DOC-3',
  title: 'Architecture',
  location: { kind: 'space', id: ID },
  revision: 2,
  updatedAt: AT,
  score: 0.016,
  matched: ['semantic'],
  snippet: [{ text: 'Start of the body…', match: false }],
};

describe('[contracts:hybrid-search] the hybrid search contracts', () => {
  it('[contracts:hybrid-search] SearchInput: the task search request plus kinds, with a sorted period', () => {
    expect(SEARCH_KINDS).toEqual(['task', 'doc']);
    expect(SEARCH_LAYERS).toEqual(['lexical', 'semantic']);
    expect(SearchInput.parse({ q: ' script ' })).toEqual({ q: 'script', limit: 20 });
    expect(SearchInput.parse({ q: 'x', kinds: ['doc'], listIds: [LIST], statusGroups: ['closed'], updatedFrom: AT, updatedTo: AT })).toMatchObject({ kinds: ['doc'] });
    for (const invalid of [{ q: '' }, { q: 'x', kinds: ['chat'] }, { q: 'x', kinds: ['task', 'doc', 'task'] }, { q: 'x', updatedFrom: AT, updatedTo: '2026-11-18T00:00:00.000Z' }, { q: 'x', limit: 51 }]) {
      expect(SearchInput.safeParse(invalid).success).toBe(false);
    }
  });

  it('[contracts:hybrid-search] SearchHit is a union by kind: task with matched, doc with location, revision and excerpt', () => {
    expect(TaskSearchHit.parse({ ...task, kind: 'task', matched: ['lexical', 'semantic'] }).kind).toBe('task');
    expect(SearchHit.parse(doc)).toEqual(doc);
    expect(DocSearchHit.safeParse({ ...doc, ref: 'TASK-3' }).success).toBe(false);
    expect(SearchHit.safeParse({ ...doc, kind: 'chat' }).success).toBe(false);
    expect(SearchHit.safeParse({ ...task, kind: 'task' }).success).toBe(false);
    expect(SearchHit.safeParse({ ...doc, matched: ['words'] }).success).toBe(false);
  });

  it('[contracts:hybrid-search] SearchPage requires degraded and layers (at least one layer)', () => {
    expect(SearchPage.safeParse({ items: [doc], nextCursor: null, degraded: false, layers: ['lexical'] }).success).toBe(true);
    expect(SearchPage.safeParse({ items: [], nextCursor: null, layers: ['lexical'] }).success).toBe(false);
    expect(SearchPage.safeParse({ items: [], nextCursor: null, degraded: true }).success).toBe(false);
    expect(SearchPage.safeParse({ items: [], nextCursor: null, degraded: true, layers: [] }).success).toBe(false);
  });

  it('[contracts:hybrid-search] the search tool accepts the filters and kinds and returns SearchHit with degraded and layers', () => {
    expect(SearchToolInput.parse({ q: 'x', listIds: [LIST], statusGroups: ['active'], updatedFrom: AT, updatedTo: AT, kinds: ['task'], cursor: 'abc' })).toEqual({
      q: 'x',
      limit: 20,
      listIds: [LIST],
      statusGroups: ['active'],
      updatedFrom: AT,
      updatedTo: AT,
      kinds: ['task'],
      cursor: 'abc',
    });
    expect(SearchToolInput.safeParse({ q: 'x', statusGroups: ['open'] }).success).toBe(false);
    expect(SearchToolInput.safeParse({ q: 'x', updatedFrom: AT, updatedTo: '2026-01-01T00:00:00.000Z' }).success).toBe(false);
    expect(SearchToolOutput.safeParse({ items: [doc, { ...task, kind: 'task', matched: ['lexical'] }], nextCursor: 'c', degraded: true, layers: ['lexical'], trace_id: TRACE_ID }).success).toBe(true);
    expect(SearchToolOutput.safeParse({ items: [task], nextCursor: null, degraded: false, layers: ['lexical'], trace_id: TRACE_ID }).success).toBe(false);
  });

  it('[contracts:hybrid-search] the /search/tasks schemas stay as they were', () => {
    expect(SearchTasksInput.safeParse({ q: 'x', kinds: ['doc'] }).success).toBe(true);
    expect(SearchTasksInput.parse({ q: 'x', kinds: ['doc'] })).toEqual({ q: 'x', limit: 20 });
    expect(TaskSearchResult.parse(task)).toEqual(task);
    expect(Object.keys(SearchTasksPage.shape)).toEqual(['items', 'nextCursor']);
  });
});
