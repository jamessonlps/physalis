import {
  CreateTaskLinkInput,
  LINK_CANDIDATES_QUERY_MAX,
  LinkCandidatesInput,
  LinkId,
  TaskId,
  validation,
  type TaskLinkRelation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';
import { taskRefFrom } from '../../../shared/domain/index.ts';

export const CYCLE_VISIT_LIMIT = 5000;

export type StoredLinkKind = 'blocks' | 'related';

export interface LinkEnds {
  readonly kind: StoredLinkKind;
  readonly fromItemId: string;
  readonly toItemId: string;
}

export function linkEnds(relation: TaskLinkRelation, taskId: string, otherTaskId: string): LinkEnds {
  switch (relation) {
    case 'blocked_by':
      return { kind: 'blocks', fromItemId: otherTaskId, toItemId: taskId };
    case 'blocks':
      return { kind: 'blocks', fromItemId: taskId, toItemId: otherTaskId };
    case 'related':
      return { kind: 'related', fromItemId: taskId, toItemId: otherTaskId };
  }
}

export function relationSeenFrom(kind: StoredLinkKind, fromItemId: string, viewerId: string): TaskLinkRelation {
  if (kind === 'related') return 'related';
  return fromItemId === viewerId ? 'blocks' : 'blocked_by';
}

export type NormalizedCreateTaskLink = {
  readonly taskId: TaskId;
  readonly relation: TaskLinkRelation;
  readonly otherTaskId: TaskId;
};

export function normalizeCreateTaskLinkInput(taskId: unknown, value: unknown): NormalizedCreateTaskLink {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(CreateTaskLinkInput, value);
  if (parsed.otherTaskId === id) throw new DomainFailure(validation([{ path: ['otherTaskId'], code: 'self_link' }]));
  return { taskId: id, relation: parsed.relation, otherTaskId: parsed.otherTaskId };
}

export type NormalizedDeleteTaskLink = { readonly taskId: TaskId; readonly linkId: LinkId };

export function normalizeDeleteTaskLinkInput(taskId: unknown, linkId: unknown): NormalizedDeleteTaskLink {
  return { taskId: parseOrFail(TaskId, taskId, ['taskId']), linkId: parseOrFail(LinkId, linkId, ['linkId']) };
}

export interface NormalizedLinkCandidates {
  readonly term: string | null;
  readonly ref: string | null;
  readonly limit: number;
}

export function normalizeLinkCandidatesInput(value: unknown): NormalizedLinkCandidates {
  const parsed = parseOrFail(LinkCandidatesInput, value);
  const issues: ValidationIssue[] = [];
  const text = parsed.q === undefined ? '' : normalizeText(parsed.q.trim(), ['q'], LINK_CANDIDATES_QUERY_MAX, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { term: text === '' ? null : text.toLowerCase(), ref: text === '' ? null : taskRefFrom(text), limit: parsed.limit };
}

export interface BlockEdge {
  readonly from: string;
  readonly to: string;
}

export interface CycleSearch {
  readonly frontier: readonly string[];
  readonly visited: ReadonlySet<string>;
}

export type CycleStep = { readonly kind: 'cycle' } | { readonly kind: 'limit' } | { readonly kind: 'free' } | { readonly kind: 'next'; readonly search: CycleSearch };

export function startCycleSearch(destination: string): CycleSearch {
  return { frontier: [destination], visited: new Set([destination]) };
}

export function advanceCycleSearch(search: CycleSearch, origin: string, edgesFromFrontier: readonly BlockEdge[], limit = CYCLE_VISIT_LIMIT): CycleStep {
  const visited = new Set(search.visited);
  const next: string[] = [];
  for (const edge of edgesFromFrontier) {
    if (edge.to === origin) return { kind: 'cycle' };
    if (visited.has(edge.to)) continue;
    visited.add(edge.to);
    next.push(edge.to);
  }
  if (visited.size > limit) return { kind: 'limit' };
  return next.length === 0 ? { kind: 'free' } : { kind: 'next', search: { frontier: next, visited } };
}

export type CycleVerdict = 'cycle' | 'free' | 'limit';

export function wouldCycle(edges: readonly BlockEdge[], origin: string, destination: string, limit = CYCLE_VISIT_LIMIT): CycleVerdict {
  if (origin === destination) return 'cycle';
  let search = startCycleSearch(destination);
  for (;;) {
    const level = new Set(search.frontier);
    const step = advanceCycleSearch(
      search,
      origin,
      edges.filter((edge) => level.has(edge.from)),
      limit,
    );
    if (step.kind !== 'next') return step.kind;
    search = step.search;
  }
}

export type PairConflict = 'already_linked' | 'opposite_link';

export function pairConflict(ends: LinkEnds, existing: readonly LinkEnds[]): PairConflict | null {
  for (const row of existing) {
    if (row.kind !== ends.kind) continue;
    if (ends.kind === 'related' || row.fromItemId === ends.fromItemId) return 'already_linked';
    return 'opposite_link';
  }
  return null;
}
