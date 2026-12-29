import {
  SEARCH_QUERY_MAX_LENGTH,
  SearchPage,
  type TaskSearchResult,
  type SearchLayer,
  type SnippetPart,
  type DocLocation,
  type HierarchyOutput,
  type DocSearchHit,
} from '@physalis/contracts';
import type { SearchResult, DocSearchResult, SearchItem, CommandPaletteTask, CommandPaletteDoc } from '@physalis/ui';

import { pathText } from '../presenters/paths';
import { pathOfNode } from './hierarchy';
import { toTaskSummary, type TaskContext } from './tasks';

export function searchQueryOf(text: string): string {
  return text.trim().slice(0, SEARCH_QUERY_MAX_LENGTH).trim();
}

export function toSearchResult(hit: TaskSearchResult, context: TaskContext, matched: readonly SearchLayer[]): SearchResult {
  const list = context.index.get(hit.listId);
  return {
    kind: 'task',
    task: toTaskSummary(hit, context),
    location: list?.location ?? '',
    statuses: list?.statuses ?? [],
    snippet: snippetOf(hit.snippet),
    matched: [...matched],
  };
}

function snippetOf(snippet: readonly SnippetPart[] | null): { text: string; match: boolean }[] | null {
  return snippet === null ? null : snippet.map((part) => ({ text: part.text, match: part.match }));
}

function docLocationText(location: DocLocation, hierarchy: HierarchyOutput): string {
  const path = pathOfNode(hierarchy, location.kind, location.id);
  return path === null ? '' : pathText(path);
}

function toDocSearchResult(hit: DocSearchHit, hierarchy: HierarchyOutput): DocSearchResult {
  return { kind: 'doc', id: hit.ref, title: hit.title, location: docLocationText(hit.location, hierarchy), snippet: snippetOf(hit.snippet), matched: [...hit.matched] };
}

export function nextHybridCursorOf(page: SearchPage): string | null {
  return page.nextCursor;
}

export interface HybridSearchView {
  items: SearchItem[];
  degraded: boolean;
  nextCursor: string | null;
}

export function toHybridSearchView(pages: readonly SearchPage[], context: TaskContext, hierarchy: HierarchyOutput): HybridSearchView {
  const seen = new Set<string>();
  const items: SearchItem[] = [];
  for (const page of pages) {
    for (const hit of page.items) {
      const key = `${hit.kind}:${hit.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(hit.kind === 'task' ? toSearchResult(hit, context, hit.matched) : toDocSearchResult(hit, hierarchy));
    }
  }
  return { items, degraded: pages.some((page) => page.degraded), nextCursor: pages.at(-1)?.nextCursor ?? null };
}

export interface PaletteResults {
  tasks: CommandPaletteTask[];
  docs: CommandPaletteDoc[];
  degraded: boolean;
}

export function toPaletteResults(page: SearchPage, context: TaskContext, hierarchy: HierarchyOutput): PaletteResults {
  const tasks: CommandPaletteTask[] = [];
  const docs: CommandPaletteDoc[] = [];
  for (const hit of page.items) {
    if (hit.kind === 'task') {
      const { task, location } = toSearchResult(hit, context, hit.matched);
      tasks.push({ ref: task.ref, title: task.title, status: task.status, location });
    } else {
      docs.push({ ref: hit.ref, title: hit.title, location: docLocationText(hit.location, hierarchy) });
    }
  }
  return { tasks, docs, degraded: page.degraded };
}
