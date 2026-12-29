import {
  CONTEXT_EXCERPT_MAX,
  CONTEXT_NODES_MAX,
  CONTEXT_RELATIONS,
  ExpandContextInput,
  type ContextCategory,
  type ContextRelation,
  type DocLocation,
  type ParsedExpandContextInput,
  type StatusGroup,
} from '@physalis/contracts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { stripMarkdown } from './search-snippet.ts';

export const RELATION_RANK: Readonly<Record<ContextRelation, number>> = {
  blocks: 0,
  blocked_by: 0,
  related: 1,
  mentions: 2,
  mentioned_by: 3,
};

export type GraphPlace = { readonly kind: 'task'; readonly listId: string } | { readonly kind: 'doc'; readonly location: DocLocation };

export interface GraphNode {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly statusGroup: StatusGroup | null;
  readonly text: string;
  readonly place: GraphPlace;
}

export interface GraphEdge {
  readonly originId: string;
  readonly relation: ContextRelation;
  readonly category: ContextCategory;
  readonly node: GraphNode;
}

export type ContextCandidate =
  | { readonly id: string; readonly kind: 'task'; readonly listId: string }
  | { readonly id: string; readonly kind: 'doc'; readonly location: DocLocation };

export interface ContextScope {
  visible(candidates: readonly ContextCandidate[]): Promise<ReadonlySet<string>>;
}

export function candidateOf(node: GraphNode): ContextCandidate {
  return { id: node.id, ...node.place };
}

export function refNumber(ref: string): number {
  const number = Number.parseInt(ref.slice(ref.indexOf('-') + 1), 10);
  return Number.isNaN(number) ? 0 : number;
}

export function compareEdges(a: GraphEdge, b: GraphEdge): number {
  return (
    RELATION_RANK[a.relation] - RELATION_RANK[b.relation] ||
    compareText(b.node.updatedAt, a.node.updatedAt) ||
    refNumber(a.node.ref) - refNumber(b.node.ref) ||
    compareText(a.node.id, b.node.id)
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function excerptOf(text: string): string {
  const plain = Array.from(stripMarkdown(text).replace(/\s+/gu, ' ').trim());
  return plain.length <= CONTEXT_EXCERPT_MAX ? plain.join('') : `${plain.slice(0, CONTEXT_EXCERPT_MAX - 1).join('').trimEnd()}…`;
}

export interface AcceptedNeighbor {
  readonly node: GraphNode;
  readonly depth: 1 | 2;
  readonly fromRef: string;
  readonly relation: ContextRelation;
  readonly category: ContextCategory;
}

export interface Origin {
  readonly id: string;
  readonly ref: string;
}

export function candidatesOf(edges: readonly GraphEdge[], skip: ReadonlySet<string>): ContextCandidate[] {
  const byId = new Map<string, GraphNode>();
  for (const edge of edges) if (!skip.has(edge.node.id) && !byId.has(edge.node.id)) byId.set(edge.node.id, edge.node);
  return [...byId.values()].map(candidateOf);
}

export interface LevelInput {
  readonly depth: 1 | 2;
  readonly origins: readonly Origin[];
  readonly edges: readonly GraphEdge[];
  readonly visible: ReadonlySet<string>;
  readonly seen: ReadonlySet<string>;
  readonly limit: number;
  readonly accepted: number;
}

export interface LevelResult {
  readonly accepted: readonly AcceptedNeighbor[];
  readonly offered: readonly string[];
}

export function acceptLevel(input: LevelInput): LevelResult {
  const byOrigin = new Map<string, GraphEdge[]>();
  const offered = new Set<string>();
  for (const edge of input.edges) {
    if (input.seen.has(edge.node.id) || !input.visible.has(edge.node.id)) continue;
    offered.add(edge.node.id);
    byOrigin.set(edge.originId, [...(byOrigin.get(edge.originId) ?? []), edge]);
  }
  const accepted: AcceptedNeighbor[] = [];
  const taken = new Set<string>();
  for (const origin of input.origins) {
    let own = 0;
    for (const edge of [...(byOrigin.get(origin.id) ?? [])].sort(compareEdges)) {
      if (taken.has(edge.node.id)) continue;
      if (own >= input.limit || input.accepted + accepted.length >= CONTEXT_NODES_MAX) break;
      taken.add(edge.node.id);
      own += 1;
      accepted.push({ node: edge.node, depth: input.depth, fromRef: origin.ref, relation: edge.relation, category: edge.category });
    }
  }
  return { accepted, offered: [...offered] };
}

export function normalizeRelations(relations: readonly ContextRelation[]): ContextRelation[] {
  return CONTEXT_RELATIONS.filter((relation) => relations.includes(relation));
}

export function normalizeExpandContextInput(value: unknown): ParsedExpandContextInput {
  const parsed = parseOrFail(ExpandContextInput, value);
  return { ...parsed, relations: normalizeRelations(parsed.relations) };
}
