import {
  NO_SEARCH_FILTERS,
  excerptOf,
  type CommandPaletteDoc,
  type CommandPaletteTask,
  type SearchFilters,
  type SearchItem,
  type SearchLayer,
  type SearchResult,
} from '@physalis/ui';

import { pathText } from '../../../api/presenters/paths';
import { PALETTE_SEARCH_LIMIT, searchPeriodBounds } from '../../../api/endpoints/search';
import type { AppState } from '../engine/types';
import { normalize } from '../../normalize-text';
import { visibleTasks, statusOf, listOf, toSummary, locationOf, locationPath } from './base';

export interface Highlighted {
  text: string;
  match: boolean;
}

export function highlight(text: string, terms: string[]): Highlighted[] {
  if (terms.length === 0) return [{ text, match: false }];
  const normalized = normalize(text);
  const marks = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    let index = normalized.indexOf(term);
    while (index !== -1) {
      for (let offset = 0; offset < term.length; offset += 1) marks[index + offset] = true;
      index = normalized.indexOf(term, index + term.length);
    }
  }
  const parts: Highlighted[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const match = marks[index] === true;
    const last = parts[parts.length - 1];
    const char = text.charAt(index);
    if (last && last.match === match) last.text += char;
    else parts.push({ text: char, match });
  }
  return parts;
}

function snippetOf(markdown: string, terms: string[]): Highlighted[] | null {
  const plain = markdown
    .replace(/\[[ xX]\]/g, '')
    .replace(/^\s*(?:[-*+]|#+|>|\d+\.)\s+/gm, '')
    .replace(/[*_`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain === '' || terms.length === 0) return null;
  const normalized = normalize(plain);
  const first = terms.map((term) => normalized.indexOf(term)).filter((index) => index >= 0);
  if (first.length === 0) return null;
  const at = Math.min(...first);
  const start = Math.max(0, at - 40);
  const end = Math.min(plain.length, at + 100);
  const text = `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`;
  return highlight(text, terms);
}

function periodBounds(state: AppState, filters: SearchFilters): { from: string | null; to: string | null } {
  return searchPeriodBounds(filters.period, state.today);
}

const RELATED_TERMS: readonly (readonly string[])[] = [
  ['copy', 'backup', 'restore'],
  ['concurrency', 'parallel', 'crdt'],
  ['revert', 'undo', 'conflict'],
  ['semantic', 'vector', 'embeddings'],
];

function relatedTo(term: string): string[] {
  if (term.length < 4) return [];
  return RELATED_TERMS.flatMap((group) => (group.some((item) => item.startsWith(term)) ? group.filter((item) => !item.startsWith(term)) : []));
}

interface Candidate {
  item: SearchItem;
  exact: boolean;
  lexical: boolean;
  score: number;
  tiebreak: [number, string | number];
}

function matchOf(
  terms: string[],
  related: string[],
  ref: string,
  title: string,
  text: string,
): { exact: boolean; lexical: boolean; semantic: boolean; score: number } | null {
  const normalizedRef = normalize(ref);
  const normalizedTitle = normalize(title);
  const normalizedText = normalize(text);
  const lexical = terms.every((term) => normalizedRef.includes(term) || normalizedTitle.includes(term) || normalizedText.includes(term));
  const semantic = related.some((term) => normalizedRef.includes(term) || normalizedTitle.includes(term) || normalizedText.includes(term));
  if (!lexical && !semantic) return null;
  const exact = terms.some((term) => normalizedRef === term);
  const score =
    (exact ? 100 : 0) + terms.filter((term) => normalizedTitle.includes(term)).length * 10 + terms.filter((term) => normalizedText.includes(term)).length;
  return { exact, lexical, semantic, score };
}

function layersOf(match: { lexical: boolean; semantic: boolean }): SearchLayer[] {
  return match.lexical ? (match.semantic ? ['lexical', 'semantic'] : ['lexical']) : ['semantic'];
}

function openingOf(markdown: string): Highlighted[] | null {
  const opening = excerptOf(markdown, 160);
  return opening === '' ? null : [{ text: opening, match: false }];
}

export function searchItems(
  state: AppState,
  query: string,
  filters: SearchFilters = NO_SEARCH_FILTERS,
  limit?: number,
): { hits: SearchItem[]; degraded: boolean } {
  const degraded = state.simulation.degradedSearch;
  const terms = normalize(query).split(/\s+/).filter((term) => term !== '');
  if (terms.length === 0) return { hits: [], degraded };
  const related = degraded ? [] : terms.flatMap(relatedTo);
  const { from, to } = periodBounds(state, filters);
  const inPeriod = (updatedAt: string) => (from === null || updatedAt >= from) && (to === null || updatedAt <= to);
  const candidates: Candidate[] = [];

  if (filters.kind !== 'doc') {
    for (const task of visibleTasks(state)) {
      if (filters.listIds.length > 0 && !filters.listIds.includes(task.listId)) continue;
      if (filters.statusGroups.length > 0 && !filters.statusGroups.includes(statusOf(listOf(state, task.listId), task.statusId).group)) continue;
      if (!inPeriod(task.updatedAt)) continue;
      const match = matchOf(terms, related, task.ref, task.title, task.descriptionMd);
      if (match === null) continue;
      candidates.push({
        item: {
          kind: 'task',
          task: toSummary(state, task),
          location: locationOf(state, task.listId),
          statuses: listOf(state, task.listId)?.statuses ?? [],
          snippet: match.lexical ? snippetOf(task.descriptionMd, terms) : openingOf(task.descriptionMd),
          matched: layersOf(match),
        },
        exact: match.exact,
        lexical: match.lexical,
        score: match.score,
        tiebreak: [0, task.position],
      });
    }
  }

  if (filters.kind !== 'task' && filters.statusGroups.length === 0) {
    for (const doc of state.docs) {
      if (filters.listIds.length > 0 && !(doc.location.kind === 'list' && filters.listIds.includes(doc.location.id))) continue;
      if (!inPeriod(doc.updatedAt)) continue;
      const match = matchOf(terms, related, doc.id, doc.title, doc.contentMd);
      if (match === null) continue;
      candidates.push({
        item: {
          kind: 'doc',
          id: doc.id,
          title: doc.title,
          location: pathText(locationPath(state, doc.location)),
          snippet: match.lexical ? snippetOf(doc.contentMd, terms) : openingOf(doc.contentMd),
          matched: layersOf(match),
        },
        exact: match.exact,
        lexical: match.lexical,
        score: match.score,
        tiebreak: [1, doc.updatedAt],
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.lexical !== b.lexical) return a.lexical ? -1 : 1;
    if (a.score !== b.score) return b.score - a.score;
    if (a.tiebreak[0] !== b.tiebreak[0]) return a.tiebreak[0] - b.tiebreak[0];
    const [, left] = a.tiebreak;
    const [, right] = b.tiebreak;
    if (typeof left === 'number' && typeof right === 'number') return left - right;
    return String(right).localeCompare(String(left));
  });
  const hits = candidates.map((candidate) => candidate.item);
  return { hits: limit === undefined ? hits : hits.slice(0, limit), degraded };
}

export function paletteSearchOf(
  state: AppState,
  query: string,
): { tasks: CommandPaletteTask[]; docs: CommandPaletteDoc[]; degraded: boolean } {
  const { hits, degraded } = searchItems(state, query, NO_SEARCH_FILTERS, PALETTE_SEARCH_LIMIT);
  return {
    tasks: hits.flatMap((hit) => (hit.kind === 'task' ? [{ ref: hit.task.ref, title: hit.task.title, status: hit.task.status, location: hit.location }] : [])),
    docs: hits.flatMap((hit) => (hit.kind === 'doc' ? [{ ref: hit.id, title: hit.title, location: hit.location }] : [])),
    degraded,
  };
}

export function searchTasks(state: AppState, query: string, filters: SearchFilters = NO_SEARCH_FILTERS): { hits: SearchResult[]; degraded: boolean } {
  const { hits, degraded } = searchItems(state, query, { ...filters, kind: 'task' });
  return { hits: hits.flatMap((hit) => (hit.kind === 'task' && hit.matched.includes('lexical') ? [hit] : [])), degraded };
}
