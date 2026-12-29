import { describe, expect, it } from 'vitest';

import type { DocSearchResult, SearchResult, Status, TaskSummary } from '#lib/domain';
import * as search from '#lib/search';
import {
  DOCS_WITHOUT_STATUS_EMPTY,
  DOCS_WITHOUT_STATUS_NOTE,
  PALETTE_DEGRADED,
  PALETTE_HIGHLIGHT_START,
  SEARCH_DEGRADED_BODY,
  SEARCH_DEGRADED_EMPTY,
  SEARCH_DEGRADED_TITLE,
  SEARCH_KIND_ARIA,
  SEARCH_KIND_FILTERS,
  SEARCH_KIND_LABEL,
  SEARCH_KIND_PREFIX,
  SEARCH_LAYER_HINT,
  SEARCH_LAYER_LABEL,
  docsOnlyWithStatus,
  isSemanticOnly,
  paletteHighlightMove,
  paletteHighlightValue,
  searchItemKey,
  statusFilterDropsDocs,
} from '#lib/search';

const todo: Status = { id: 's-todo', name: 'To do', group: 'not-started' };

const summary: TaskSummary = {
  id: 't-1',
  ref: 'TASK-1',
  title: 'Review',
  status: todo,
  priority: 'normal',
  type: 'task',
  startDate: null,
  dueDate: null,
  estimateMinutes: null,
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  assignee: null,
  blockedBy: 0,
  blocking: 0,
  updatedBy: { id: 'u', name: 'U', kind: 'human' },
  updatedAt: '2026-10-27T10:00:00-03:00',
  revision: 1,
};

describe('texts of the search with docs', () => {
  it('[ui:search-web-texts] keeps the exact texts of the warning, the badge and the type filter', () => {
    expect(SEARCH_DEGRADED_TITLE).toBe('Search by meaning is unavailable');
    expect(SEARCH_DEGRADED_BODY).toBe(
      'Results come only from the words in the search and may be incomplete. Nothing was changed. Search again in a moment.',
    );
    expect(SEARCH_DEGRADED_EMPTY).toBe('Only the words count right now. Search again in a moment.');
    expect(PALETTE_DEGRADED).toBe('Search by meaning is unavailable right now. Only the words count.');
    expect(SEARCH_LAYER_LABEL).toBe('By meaning');
    expect(SEARCH_LAYER_HINT).toBe('Found by the meaning of the text, without the search words.');
    expect(SEARCH_KIND_PREFIX).toBe('Type:');
    expect(SEARCH_KIND_ARIA).toBe('Result type');
    expect(SEARCH_KIND_FILTERS).toEqual(['all', 'task', 'doc']);
    expect(SEARCH_KIND_LABEL).toEqual({ all: 'Tasks and docs', task: 'Tasks only', doc: 'Docs only' });
    expect(DOCS_WITHOUT_STATUS_NOTE).toBe('Docs have no status. With a status filter, only tasks show up.');
    expect(DOCS_WITHOUT_STATUS_EMPTY).toBe('Docs have no status. Clear the status filter to see docs.');
  });

  it('[ui:search-web-texts] no text mentions a provider, model, cloud, local or space', () => {
    const texts = Object.values(search).flatMap((value) => (typeof value === 'string' ? [value] : []));
    expect(texts.length).toBeGreaterThanOrEqual(10);
    for (const text of [...texts, ...Object.values(SEARCH_KIND_LABEL)]) {
      expect(text).not.toMatch(/provider|model|cloud|local|space|google|openai|anthropic|ollama/i);
    }
  });
});

describe('rules of the filter and the badge', () => {
  it('only the item found by meaning alone gets the badge', () => {
    expect(isSemanticOnly(['semantic'])).toBe(true);
    expect(isSemanticOnly(['lexical'])).toBe(false);
    expect(isSemanticOnly(['lexical', 'semantic'])).toBe(false);
    expect(isSemanticOnly([])).toBe(false);
  });

  it('the status filter removes docs, unless the type is tasks only', () => {
    expect(statusFilterDropsDocs({ kind: 'all', statusGroups: ['active'] })).toBe(true);
    expect(statusFilterDropsDocs({ kind: 'doc', statusGroups: ['closed'] })).toBe(true);
    expect(statusFilterDropsDocs({ kind: 'task', statusGroups: ['active'] })).toBe(false);
    expect(statusFilterDropsDocs({ kind: 'all', statusGroups: [] })).toBe(false);
  });

  it('only docs with a status selected lets nothing through', () => {
    expect(docsOnlyWithStatus({ kind: 'doc', statusGroups: ['active'] })).toBe(true);
    expect(docsOnlyWithStatus({ kind: 'all', statusGroups: ['active'] })).toBe(false);
    expect(docsOnlyWithStatus({ kind: 'doc', statusGroups: [] })).toBe(false);
  });

  it('an item key joins the type and the id', () => {
    const doc: DocSearchResult = { kind: 'doc', id: 'DOC-1', title: 'a', location: '', snippet: null, matched: ['lexical'] };
    const task: SearchResult = { kind: 'task', task: summary, location: 'x', statuses: [todo], snippet: null, matched: ['lexical'] };
    expect(searchItemKey(doc)).toBe('doc:DOC-1');
    expect(searchItemKey(task)).toBe('task:t-1');
  });
});

describe('palette highlight', () => {
  const typed = ['search-all', 'action:theme'];
  const results = ['task:TASK-1', 'task:TASK-2', 'doc:DOC-3', 'search-all', 'action:theme'];

  it('[ui:palette-highlight] without the person moving it, the highlight goes to the first item, also when the results arrive after the text', () => {
    expect(PALETTE_HIGHLIGHT_START).toEqual({ value: '', moved: false });
    let highlight = paletteHighlightMove(PALETTE_HIGHLIGHT_START, typed, 'search-all');
    expect(highlight.moved).toBe(false);
    expect(paletteHighlightValue(highlight, typed)).toBe('search-all');
    expect(paletteHighlightValue(highlight, results)).toBe('task:TASK-1');
    highlight = paletteHighlightMove(highlight, results, 'task:TASK-1');
    expect(highlight).toEqual({ value: 'task:TASK-1', moved: false });
    expect(paletteHighlightMove(highlight, results, 'task:TASK-9')).toEqual({ value: 'task:TASK-1', moved: false });
    expect(paletteHighlightValue(PALETTE_HIGHLIGHT_START, [])).toBe('');
  });

  it('[ui:palette-highlight] after moving, the highlight stays on the chosen item while it exists and goes back to the first one when it disappears', () => {
    const start = paletteHighlightMove(PALETTE_HIGHLIGHT_START, results, 'task:TASK-1');
    const moved = paletteHighlightMove(start, results, 'doc:DOC-3');
    expect(moved).toEqual({ value: 'doc:DOC-3', moved: true });
    const more = ['task:TASK-0', ...results];
    expect(paletteHighlightValue(moved, more)).toBe('doc:DOC-3');
    const without = ['task:TASK-1', 'task:TASK-2', 'search-all', 'action:theme'];
    expect(paletteHighlightValue(moved, without)).toBe('task:TASK-1');
    const back = paletteHighlightMove(moved, without, 'task:TASK-1');
    expect(back).toEqual({ value: 'task:TASK-1', moved: true });
    expect(paletteHighlightMove(back, without, 'task:TASK-1')).toBe(back);
  });

  it('[ui:palette-highlight] new text resets "moved": the highlight goes back to following the first item', () => {
    const moved = paletteHighlightMove(PALETTE_HIGHLIGHT_START, results, 'task:TASK-2');
    expect(moved.moved).toBe(true);
    const fresh = PALETTE_HIGHLIGHT_START;
    expect(paletteHighlightValue(fresh, results)).toBe('task:TASK-1');
    expect(paletteHighlightValue(fresh, ['doc:DOC-3', 'task:TASK-2'])).toBe('doc:DOC-3');
  });
});
