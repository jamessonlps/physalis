import { CONTEXT_EXCERPT_MAX, CONTEXT_NODES_MAX, CONTEXT_RELATIONS, ListId, SpaceId, type ContextRelation } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  acceptLevel,
  candidateOf,
  candidatesOf,
  compareEdges,
  excerptOf,
  normalizeExpandContextInput,
  normalizeRelations,
  refNumber,
  RELATION_RANK,
  type GraphEdge,
  type GraphNode,
} from './context-expansion.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const LIST = ListId.parse('00000000-0000-7000-8000-00000000aaaa');
const SPACE = SpaceId.parse('00000000-0000-7000-8000-00000000bbbb');
let counter = 0;
function node(ref: string, overrides: Partial<GraphNode> = {}): GraphNode {
  counter += 1;
  return {
    id: `00000000-0000-7000-8000-${String(counter).padStart(12, '0')}`,
    ref,
    title: `Title of ${ref}`,
    updatedAt: '2026-11-10T12:00:00.000000Z',
    statusGroup: ref.startsWith('TASK') ? 'active' : null,
    text: '',
    place: ref.startsWith('TASK') ? { kind: 'task', listId: LIST } : { kind: 'doc', location: { kind: 'space', id: SPACE } },
    ...overrides,
  };
}

function edge(origin: { id: string }, target: GraphNode, relation: ContextRelation = 'mentions'): GraphEdge {
  return { originId: origin.id, relation, category: relation === 'mentions' || relation === 'mentioned_by' ? 'extracted' : 'manual', node: target };
}

const all = (nodes: readonly GraphEdge[]) => new Set(nodes.map((item) => item.node.id));
const refs = (result: ReturnType<typeof acceptLevel>) => result.accepted.map((neighbor) => neighbor.node.ref);

describe('[core:context-order-and-limits] the order of the neighbors', () => {
  it('[core:context-order-and-limits] relation (blocks and blocked_by together, related, mentions, mentioned_by), most recent update, ref number and id', () => {
    expect(RELATION_RANK).toEqual({ blocks: 0, blocked_by: 0, related: 1, mentions: 2, mentioned_by: 3 });
    const origin = node('TASK-1');
    const old = '2026-11-01T00:00:00.000000Z';
    const recent = '2026-11-09T00:00:00.000000Z';
    const edges = [
      edge(origin, node('TASK-30', { updatedAt: old }), 'mentioned_by'),
      edge(origin, node('TASK-31', { updatedAt: recent }), 'mentions'),
      edge(origin, node('TASK-32', { updatedAt: old }), 'related'),
      edge(origin, node('TASK-40', { updatedAt: old }), 'blocked_by'),
      edge(origin, node('TASK-41', { updatedAt: recent }), 'blocks'),
      edge(origin, node('TASK-9', { updatedAt: old }), 'mentions'),
      edge(origin, node('DOC-5', { updatedAt: old }), 'mentions'),
      edge(origin, node('TASK-5', { updatedAt: old }), 'mentions'),
    ];
    const sorted = [...edges].sort(compareEdges).map((item) => [item.relation, item.node.ref]);
    expect(sorted).toEqual([
      ['blocks', 'TASK-41'],
      ['blocked_by', 'TASK-40'],
      ['related', 'TASK-32'],
      ['mentions', 'TASK-31'],
      ['mentions', 'DOC-5'],
      ['mentions', 'TASK-5'],
      ['mentions', 'TASK-9'],
      ['mentioned_by', 'TASK-30'],
    ]);
  });

  it('[core:context-order-and-limits] the id breaks the tie when everything else is equal, and a ref outside the pattern counts as 0', () => {
    const origin = node('TASK-1');
    const a = node('TASK-7');
    const b = node('TASK-7');
    expect(compareEdges(edge(origin, a), edge(origin, b))).toBeLessThan(0);
    expect(compareEdges(edge(origin, b), edge(origin, a))).toBeGreaterThan(0);
    expect(compareEdges(edge(origin, a), edge(origin, a))).toBe(0);
    expect(refNumber('TASK-12')).toBe(12);
    expect(refNumber('without-number')).toBe(0);
  });

  it('[core:context-order-and-limits] the request\'s relations come out without repetition and in the contract order', () => {
    expect(normalizeRelations(['mentioned_by', 'blocks', 'mentioned_by', 'related'])).toEqual(['blocks', 'related', 'mentioned_by']);
    expect(normalizeExpandContextInput({ ref: 'TASK-3' })).toEqual({ ref: 'TASK-3', depth: 1, limit: 10, relations: [...CONTEXT_RELATIONS] });
    expect(normalizeExpandContextInput({ ref: 'DOC-3', depth: 2, limit: 5, relations: ['mentions', 'blocks', 'mentions'] })).toEqual({ ref: 'DOC-3', depth: 2, limit: 5, relations: ['blocks', 'mentions'] });
    for (const invalid of [{ ref: 'task-3' }, { ref: 'TASK-3', depth: 3 }, { ref: 'TASK-3', limit: 26 }, { ref: 'TASK-3', relations: [] }, {}]) {
      expect(() => normalizeExpandContextInput(invalid)).toThrow(DomainFailure);
    }
    expect(() => normalizeExpandContextInput({ ref: 'TASK-3', depth: 5 })).toThrow(expect.objectContaining({ error: { kind: 'validation', issues: [{ path: ['depth'], code: 'too_big' }] } }));
  });
});

describe('[core:context-order-and-limits] excerpt', () => {
  it('[core:context-order-and-limits] no Markdown, on a single line, and cut at 240 code points with an ellipsis that counts toward the limit', () => {
    expect(excerptOf('# Title\n\nA **text** with [link](https://x.test) and `code`.')).toBe('Title A text with link and code.');
    expect(excerptOf('')).toBe('');
    const long = excerptOf('word '.repeat(100));
    expect(Array.from(long)).toHaveLength(CONTEXT_EXCERPT_MAX);
    expect(long.endsWith('…')).toBe(true);
    const emoji = excerptOf('😀'.repeat(300));
    expect(Array.from(emoji)).toHaveLength(CONTEXT_EXCERPT_MAX);
    expect(excerptOf('a'.repeat(CONTEXT_EXCERPT_MAX))).toBe('a'.repeat(CONTEXT_EXCERPT_MAX));
  });
});

describe('[core:context-order-and-limits] one level of the expansion', () => {
  const center = node('TASK-1');

  it('[core:context-order-and-limits] the scope candidate takes the task\'s list or the doc\'s location, and an already seen or hidden node is not asked about', () => {
    const task = node('TASK-2');
    const doc = node('DOC-2');
    const seen = node('TASK-3');
    const edges = [edge(center, task), edge(center, doc), edge(center, doc, 'related'), edge(center, seen)];
    expect(candidateOf(task)).toEqual({ id: task.id, kind: 'task', listId: LIST });
    expect(candidateOf(doc)).toEqual({ id: doc.id, kind: 'doc', location: { kind: 'space', id: SPACE } });
    expect(candidatesOf(edges, new Set([seen.id])).map((candidate) => candidate.id)).toEqual([task.id, doc.id]);
    expect(candidatesOf(edges, new Set([seen.id, doc.id])).map((candidate) => candidate.id)).toEqual([task.id]);
  });

  it('[core:context-order-and-limits] the limit applies per origin node, after visibility: the invisible one does not even take a slot', () => {
    const hiddenOne = node('TASK-10');
    const targets = [node('TASK-11'), node('TASK-12'), node('TASK-13'), node('TASK-14')];
    const edges = [edge(center, hiddenOne, 'blocks'), ...targets.map((target) => edge(center, target))];
    const visible = new Set(targets.map((target) => target.id));
    const result = acceptLevel({ depth: 1, origins: [{ id: center.id, ref: center.ref }], edges, visible, seen: new Set([center.id]), limit: 2, accepted: 0 });
    expect(refs(result)).toEqual(['TASK-11', 'TASK-12']);
    expect([...result.offered].sort()).toEqual(targets.map((target) => target.id).sort());
    expect(result.accepted.every((neighbor) => neighbor.fromRef === 'TASK-1' && neighbor.depth === 1)).toBe(true);
    const wide = acceptLevel({ depth: 1, origins: [{ id: center.id, ref: center.ref }], edges, visible, seen: new Set([center.id]), limit: 10, accepted: 0 });
    expect(refs(wide)).toEqual(['TASK-11', 'TASK-12', 'TASK-13', 'TASK-14']);
  });

  it('[core:context-order-and-limits] a node that appears from two origins enters once, at the first, and does not spend the second one\'s limit', () => {
    const first = node('TASK-20');
    const second = node('TASK-21');
    const shared = node('TASK-22');
    const own = node('TASK-23');
    const edges = [edge(first, shared), edge(second, shared, 'related'), edge(second, own)];
    const result = acceptLevel({
      depth: 2,
      origins: [{ id: first.id, ref: first.ref }, { id: second.id, ref: second.ref }],
      edges,
      visible: all(edges),
      seen: new Set([center.id, first.id, second.id]),
      limit: 1,
      accepted: 2,
    });
    expect(result.accepted.map((neighbor) => [neighbor.node.ref, neighbor.fromRef, neighbor.relation, neighbor.depth])).toEqual([
      ['TASK-22', 'TASK-20', 'mentions', 2],
      ['TASK-23', 'TASK-21', 'mentions', 2],
    ]);
  });

  it('[core:context-order-and-limits] a node already seen (the center, or accepted before) never comes back, and the same endpoint through two edges keeps the best-placed one', () => {
    const neighbor = node('TASK-30');
    const edges = [edge(center, center, 'related'), edge(center, neighbor, 'mentions'), edge(center, neighbor, 'blocks')];
    const result = acceptLevel({ depth: 1, origins: [{ id: center.id, ref: center.ref }], edges, visible: all(edges), seen: new Set([center.id]), limit: 5, accepted: 0 });
    expect(result.accepted.map((item) => [item.node.ref, item.relation, item.category])).toEqual([['TASK-30', 'blocks', 'manual']]);
    expect(result.offered).toEqual([neighbor.id]);
  });

  it('[core:context-order-and-limits] the node cap counts what was already accepted in the earlier levels', () => {
    const targets = Array.from({ length: 5 }, (_unused, index) => node(`TASK-${String(40 + index)}`));
    const edges = targets.map((target) => edge(center, target));
    const result = acceptLevel({
      depth: 2,
      origins: [{ id: center.id, ref: center.ref }],
      edges,
      visible: all(edges),
      seen: new Set([center.id]),
      limit: 25,
      accepted: CONTEXT_NODES_MAX - 2,
    });
    expect(refs(result)).toEqual(['TASK-40', 'TASK-41']);
    expect(result.offered).toHaveLength(5);
    const full = acceptLevel({ depth: 2, origins: [{ id: center.id, ref: center.ref }], edges, visible: all(edges), seen: new Set([center.id]), limit: 25, accepted: CONTEXT_NODES_MAX });
    expect(full.accepted).toEqual([]);
  });

  it('[core:context-order-and-limits] an invisible node is not the origin of the next level: with no accepted origins, there is nothing to expand', () => {
    const hidden = node('TASK-50');
    const edges = [edge(center, hidden)];
    const result = acceptLevel({ depth: 1, origins: [{ id: center.id, ref: center.ref }], edges, visible: new Set(), seen: new Set([center.id]), limit: 10, accepted: 0 });
    expect(result).toEqual({ accepted: [], offered: [] });
  });
});
