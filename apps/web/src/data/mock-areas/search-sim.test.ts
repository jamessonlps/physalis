import { addDays, NO_SEARCH_FILTERS, type SearchFilters, type SearchItem } from '@physalis/ui';
import { beforeEach, describe, expect, it } from 'vitest';

import { paletteSearchOf, searchItems, searchTasks } from './selectors/search';
import { getState, resetState, setSimulation } from './engine/store';

beforeEach(() => {
  resetState();
});

function idsOf(items: SearchItem[]): string[] {
  return items.map((item) => (item.kind === 'task' ? item.task.ref : item.id));
}

function find(query: string, filters: SearchFilters = NO_SEARCH_FILTERS) {
  return searchItems(getState(), query, filters);
}

function byWords(items: SearchItem[]): SearchItem[] {
  return items.filter((item) => item.matched.includes('lexical'));
}

describe('[web:search-web-mock-docs] the simulation searches tasks and docs', () => {
  it('[web:search-web-mock-docs] finds a task and a doc by title, and the one with more terms in the title and the text comes first', () => {
    expect(idsOf(byWords(find('crdt').hits))).toEqual(['doc-crdt', 'TASK-147']);
  });

  it('[web:search-web-mock-docs] finds the doc by its text, without accents, with the excerpt marked and the location in text', () => {
    const { hits } = find('RÉSTORE');
    const doc = hits.find((item) => item.kind === 'doc' && item.id === 'doc-backup');

    expect(doc).toMatchObject({ kind: 'doc', title: 'Backup and restore', matched: ['lexical', 'semantic'] });
    expect(doc?.snippet?.filter((part) => part.match).map((part) => part.text.toLowerCase())).toEqual(['restore', 'restore']);
    expect(doc?.location).toMatch(/Backend$/);
    expect(hits.some((item) => item.kind === 'task' && item.task.ref === 'TASK-107')).toBe(true);
  });

  it('[web:search-web-mock-docs] the exact ref comes first, of a task or of a doc, in any letter case', () => {
    expect(idsOf(find('task-107').hits).slice(0, 2)).toEqual(['TASK-107', 'doc-backup']);
    expect(idsOf(find('DOC-SEARCH').hits)).toEqual(['doc-search']);
  });

  it('[web:search-web-mock-docs] ties: tasks keep their position and docs keep the most recent change', () => {
    const docs = byWords(find('revis').hits).flatMap((item) => (item.kind === 'doc' ? [item.id] : []));
    const state = getState();
    const updated = (id: string) => state.docs.find((doc) => doc.id === id)?.updatedAt ?? '';

    expect(docs.length).toBeGreaterThan(1);
    expect(docs).toEqual([...docs].sort((a, b) => updated(b).localeCompare(updated(a))));
    expect(idsOf(find('revis').hits)[0]).toBe('TASK-108');
  });

  it('[web:search-web-mock-docs] the type filters: only docs, only tasks, and both', () => {
    expect(idsOf(find('backup', { ...NO_SEARCH_FILTERS, kind: 'doc' }).hits)).toEqual(['doc-backup']);
    expect(idsOf(find('backup', { ...NO_SEARCH_FILTERS, kind: 'task' }).hits)).toEqual(['TASK-107', 'TASK-144']);
    expect(idsOf(find('backup').hits)).toEqual(['doc-backup', 'TASK-107', 'TASK-144']);
  });

  it('[web:search-web-mock-docs] a status group removes the docs, even with "Docs only" (a doc has no status)', () => {
    const notStarted: SearchFilters = { ...NO_SEARCH_FILTERS, statusGroups: ['not-started'] };

    expect(idsOf(find('backup', notStarted).hits)).toEqual(['TASK-107', 'TASK-144']);
    expect(find('backup', { ...notStarted, kind: 'doc' }).hits).toEqual([]);
  });

  it('[web:search-web-mock-docs] the lists bring the tasks of those lists and the docs that stay in them, and only them', () => {
    expect(idsOf(find('backup', { ...NO_SEARCH_FILTERS, listIds: ['backend'] }).hits)).toEqual(['doc-backup', 'TASK-107']);
    expect(idsOf(byWords(find('crdt', { ...NO_SEARCH_FILTERS, listIds: ['backend'] }).hits))).toEqual([]);
  });

  it('[web:search-web-mock-docs] the period counts by the last change, in both', () => {
    const today = getState().today;
    const recent: SearchFilters = { ...NO_SEARCH_FILTERS, kind: 'doc', period: { kind: 'custom', from: addDays(today, -3), to: null } };

    expect(idsOf(find('o', recent).hits)).toContain('doc-renovation');
    expect(idsOf(find('o', recent).hits)).not.toContain('doc-view');
    expect(idsOf(find('o', recent).hits)).not.toContain('doc-crdt');
    const longAgo: SearchFilters = { ...NO_SEARCH_FILTERS, period: { kind: 'custom', from: '2000-01-01', to: '2000-01-02' } };
    expect(find('o', longAgo).hits).toEqual([]);
  });

  it('[web:search-web-mock-docs] empty text finds nothing, and the limit cuts the list', () => {
    expect(find('   ').hits).toEqual([]);
    expect(searchItems(getState(), 'revis', NO_SEARCH_FILTERS, 3).hits).toHaveLength(3);
  });

  it('[web:search-web-mock-docs] the conversation\'s tasks-only search ignores docs and what only the meaning found', () => {
    const { hits } = searchTasks(getState(), 'copy');
    expect(hits).toEqual([]);
    expect(idsOf(searchTasks(getState(), 'backup').hits)).toEqual(['TASK-107', 'TASK-144']);
  });
});

describe('[web:search-web-mock-meaning] the simulation\'s meaning layer', () => {
  it('[web:search-web-mock-meaning] the item without the word but with a related term comes in with the meaning only, without a marked excerpt', () => {
    const { hits } = find('copy');

    expect(idsOf(hits)).toEqual(['TASK-107', 'TASK-144', 'doc-backup']);
    for (const item of hits) {
      expect(item.matched).toEqual(['semantic']);
      expect(item.snippet?.some((part) => part.match) ?? false).toBe(false);
    }
  });

  it('[web:search-web-mock-meaning] the item with the word and also a related term has both layers', () => {
    const { hits } = find('backup');
    const layers = Object.fromEntries(hits.map((item) => [item.kind === 'task' ? item.task.ref : item.id, item.matched]));

    expect(layers).toEqual({ 'doc-backup': ['lexical', 'semantic'], 'TASK-107': ['lexical', 'semantic'], 'TASK-144': ['lexical'] });
  });

  it('[web:search-web-mock-meaning] the finds by meaning alone come after the finds by word', () => {
    const matched = find('conflict').hits.map((item) => item.matched.includes('lexical'));
    const firstSemanticOnly = matched.indexOf(false);

    expect(firstSemanticOnly).toBeGreaterThan(0);
    expect(matched.slice(firstSemanticOnly).every((lexical) => !lexical)).toBe(true);
    expect(matched.slice(0, firstSemanticOnly).every(Boolean)).toBe(true);
  });

  it('[web:search-web-mock-meaning] with the meaning search off there is degraded, no semantic item, and the descriptions are still searched', () => {
    const normal = find('debit');
    setSimulation({ degradedSearch: true });
    const degraded = find('debit');

    expect(normal.degraded).toBe(false);
    expect(degraded.degraded).toBe(true);
    expect(idsOf(degraded.hits)).toContain('TASK-104');
    expect(idsOf(degraded.hits)).toEqual(idsOf(normal.hits));
    expect(find('copy').hits).toEqual([]);
    expect(find('backup').hits.some((item) => item.matched.includes('semantic'))).toBe(false);
    expect(find('backup').hits.map((item) => item.matched)).toEqual([['lexical'], ['lexical'], ['lexical']]);
  });
});

describe('[web:search-web-mock-palette] the simulated palette', () => {
  it('[web:search-web-mock-palette] returns tasks and docs separately, each group in the search\'s order, with the palette\'s fields', () => {
    const { tasks, docs, degraded } = paletteSearchOf(getState(), 'backup');

    expect(tasks.map((task) => task.ref)).toEqual(['TASK-107', 'TASK-144']);
    expect(docs.map((doc) => doc.ref)).toEqual(['doc-backup']);
    expect(tasks[0]).toMatchObject({ title: 'Daily backup with tested restore', location: 'Physalis › v0.0 › Backend' });
    expect(Object.keys(tasks[0] ?? {}).sort()).toEqual(['location', 'ref', 'status', 'title']);
    expect(Object.keys(docs[0] ?? {}).sort()).toEqual(['location', 'ref', 'title']);
    expect(degraded).toBe(false);
  });

  it('[web:search-web-mock-palette] brings at most 8 items, and with no result there is no item', () => {
    const { tasks, docs } = paletteSearchOf(getState(), 'a');

    expect(tasks.length + docs.length).toBe(8);
    expect(paletteSearchOf(getState(), 'zzzz')).toEqual({ tasks: [], docs: [], degraded: false });
    expect(paletteSearchOf(getState(), '  ')).toEqual({ tasks: [], docs: [], degraded: false });
  });

  it('[web:search-web-mock-palette] passes the degraded flag, and without the meaning the palette only has the words', () => {
    setSimulation({ degradedSearch: true });

    expect(paletteSearchOf(getState(), 'copy')).toEqual({ tasks: [], docs: [], degraded: true });
    expect(paletteSearchOf(getState(), 'backup').degraded).toBe(true);
  });
});
