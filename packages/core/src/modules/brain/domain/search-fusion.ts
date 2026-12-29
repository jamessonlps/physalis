import {
  DOC_REF_PATTERN,
  DocRef,
  SEARCH_KINDS,
  SEARCH_LAYERS,
  SearchInput,
  STATUS_GROUPS,
  validation,
  type ListId,
  type SearchKind,
  type SearchLayer,
  type SnippetPart,
  type StatusGroup,
} from '@physalis/contracts';
import { decodeCursor, encodeCursor } from '../../../shared/domain/index.ts';
import { HybridSearchCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { SNIPPET_ELLIPSIS, stripMarkdown } from './search-snippet.ts';
import { taskRefFrom } from '../../../shared/domain/index.ts';

export const RRF_K = 60;
export const SEARCH_CANDIDATES_PER_LIST = 100;
export const SEMANTIC_MAX_DISTANCE = 0.5;
export const SEARCH_SEMANTIC_TIMEOUT_MS = 2000;
export const SEMANTIC_LEAD_MAX = 200;
export const SEARCH_OPERATION = 'search';

export interface SearchCandidate {
  readonly kind: SearchKind;
  readonly id: string;
  readonly chunkId: string | null;
}

export interface CandidateList {
  readonly layer: SearchLayer;
  readonly candidates: readonly SearchCandidate[];
}

export interface FusedHit {
  readonly kind: SearchKind;
  readonly id: string;
  readonly exact: boolean;
  readonly score: number;
  readonly matched: readonly SearchLayer[];
  readonly chunks: Readonly<Partial<Record<SearchLayer, string>>>;
}

export interface ExactHit {
  readonly kind: SearchKind;
  readonly id: string;
}

interface Accumulated {
  kind: SearchKind;
  id: string;
  score: number;
  layers: Set<SearchLayer>;
  chunks: Partial<Record<SearchLayer, { chunkId: string; position: number }>>;
}

export function compareHits(a: Pick<FusedHit, 'exact' | 'score' | 'id'>, b: Pick<FusedHit, 'exact' | 'score' | 'id'>): number {
  if (a.exact !== b.exact) return a.exact ? -1 : 1;
  if (a.score !== b.score) return b.score - a.score;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function fuseCandidates(lists: readonly CandidateList[], exact: ExactHit | null): FusedHit[] {
  const byId = new Map<string, Accumulated>();
  const entry = (kind: SearchKind, id: string): Accumulated => {
    const found = byId.get(id);
    if (found !== undefined) return found;
    const created: Accumulated = { kind, id, score: 0, layers: new Set(), chunks: {} };
    byId.set(id, created);
    return created;
  };
  for (const list of lists) {
    const seen = new Set<string>();
    list.candidates.forEach((candidate, index) => {
      if (seen.has(candidate.id)) return;
      seen.add(candidate.id);
      const position = index + 1;
      const item = entry(candidate.kind, candidate.id);
      item.score += 1 / (RRF_K + position);
      item.layers.add(list.layer);
      const best = item.chunks[list.layer];
      if (candidate.chunkId !== null && (best === undefined || position < best.position)) item.chunks[list.layer] = { chunkId: candidate.chunkId, position };
    });
  }
  if (exact !== null) entry(exact.kind, exact.id).layers.add('lexical');
  return [...byId.values()]
    .map((item) => ({
      kind: item.kind,
      id: item.id,
      exact: exact !== null && exact.id === item.id,
      score: item.score,
      matched: SEARCH_LAYERS.filter((layer) => item.layers.has(layer)),
      chunks: Object.fromEntries(Object.entries(item.chunks).map(([layer, chunk]) => [layer, chunk.chunkId])),
    }))
    .sort(compareHits);
}

export type SemanticOutcome = 'ok' | 'failed';

export function searchLayers(outcomes: readonly SemanticOutcome[]): { readonly degraded: boolean; readonly layers: SearchLayer[] } {
  return {
    degraded: outcomes.includes('failed'),
    layers: outcomes.includes('ok') ? ['lexical', 'semantic'] : ['lexical'],
  };
}

export interface NormalizedHybridSearch {
  readonly q: string;
  readonly limit: number;
  readonly exactRef: string | null;
  readonly listIds: readonly ListId[] | null;
  readonly statusGroups: readonly StatusGroup[] | null;
  readonly updatedFrom: string | null;
  readonly updatedTo: string | null;
  readonly updatedBefore: string | null;
  readonly kinds: readonly SearchKind[];
  readonly after: HybridSearchCursorKey | null;
  readonly queryHash: string;
}

export function docRefFrom(text: string): DocRef | null {
  const candidate = text.trim().toUpperCase();
  return DOC_REF_PATTERN.test(candidate) ? DocRef.parse(candidate) : null;
}

function canonicalInstant(value: string | undefined): string | null {
  return value === undefined ? null : new Date(value).toISOString();
}

export function normalizeHybridSearch(value: unknown): NormalizedHybridSearch {
  const parsed = parseOrFail(SearchInput, value);
  const q = parsed.q.normalize('NFC');
  const wantedLists = parsed.listIds ?? [];
  const wantedGroups = parsed.statusGroups ?? [];
  const wantedKinds = parsed.kinds ?? [];
  const listIds = wantedLists.length === 0 ? null : [...new Set(wantedLists)].sort();
  const statusGroups = wantedGroups.length === 0 ? null : STATUS_GROUPS.filter((group) => wantedGroups.includes(group));
  const kinds = wantedKinds.length === 0 ? [...SEARCH_KINDS] : SEARCH_KINDS.filter((kind) => wantedKinds.includes(kind));
  const updatedFrom = canonicalInstant(parsed.updatedFrom);
  const updatedTo = canonicalInstant(parsed.updatedTo);
  const updatedBefore = updatedTo === null ? null : new Date(Date.parse(updatedTo) + 1).toISOString();
  const queryHash = requestHash(SEARCH_OPERATION, { q, listIds, statusGroups, updatedFrom, updatedTo, kinds });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, HybridSearchCursorKey);
  return { q, limit: parsed.limit, exactRef: taskRefFrom(q) ?? docRefFrom(q), listIds, statusGroups, updatedFrom, updatedTo, updatedBefore, kinds, after, queryHash };
}

export function assertCursorLayers(after: HybridSearchCursorKey | null, layers: readonly SearchLayer[]): void {
  if (after === null) return;
  if (after.l.length !== layers.length || after.l.some((layer, index) => layers[index] !== layer)) {
    throw new DomainFailure(validation([{ path: ['cursor'], code: 'cursor_stale' }]));
  }
}

function isAfter(hit: FusedHit, key: HybridSearchCursorKey): boolean {
  return compareHits(hit, { exact: key.x, score: Number(key.s), id: key.id }) > 0;
}

export function pageOfFusion(
  fused: readonly FusedHit[],
  search: Pick<NormalizedHybridSearch, 'after' | 'limit' | 'queryHash'>,
  layers: readonly SearchLayer[],
): { readonly hits: FusedHit[]; readonly nextCursor: string | null } {
  const { after } = search;
  const rest = after === null ? [...fused] : fused.filter((hit) => isAfter(hit, after));
  const hits = rest.slice(0, search.limit);
  const last = hits.at(-1);
  const nextCursor =
    rest.length > search.limit && last !== undefined
      ? encodeCursor(search.queryHash, HybridSearchCursorKey.parse({ x: last.exact, s: String(last.score), id: last.id, l: [...layers] }))
      : null;
  return { hits, nextCursor };
}

export function chunkBody(text: string): string {
  const blank = text.indexOf('\n\n');
  return blank < 0 ? '' : text.slice(blank + 2);
}

export function semanticLead(body: string): SnippetPart[] | null {
  const plain = stripMarkdown(body).replace(/\s+/gu, ' ').trim();
  if (plain === '') return null;
  const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(plain), (piece) => piece.segment);
  if (graphemes.length <= SEMANTIC_LEAD_MAX) return [{ text: plain, match: false }];
  return [{ text: `${graphemes.slice(0, SEMANTIC_LEAD_MAX).join('').trimEnd()}${SNIPPET_ELLIPSIS}`, match: false }];
}
