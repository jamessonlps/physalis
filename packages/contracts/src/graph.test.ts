import { describe, expect, it } from 'vitest';
import {
  CONTEXT_EXCERPT_MAX,
  CONTEXT_NODES_MAX,
  CONTEXT_RELATIONS,
  ContextNode,
  ExpandContextInput,
  ExpandContextOutput,
  TaskContentSummary,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const NODE = { id: ID, ref: 'TASK-1', kind: 'task', title: 'Record', excerpt: '', statusGroup: 'active' };

describe('[contracts:links-and-context] graph', () => {
  it('[contracts:links-and-context] the relations are always the five, from the point of view of the origin node', () => {
    expect(CONTEXT_RELATIONS).toEqual(['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by']);
  });

  it('[contracts:links-and-context] the excerpt has up to 240 code points (an emoji counts as one)', () => {
    expect(ContextNode.safeParse({ ...NODE, excerpt: '😀'.repeat(CONTEXT_EXCERPT_MAX) }).success).toBe(true);
    expect(ContextNode.safeParse({ ...NODE, excerpt: 'a'.repeat(CONTEXT_EXCERPT_MAX + 1) }).success).toBe(false);
    expect(ContextNode.safeParse({ ...NODE, ref: 'FILE-1' }).success).toBe(false);
    expect(ContextNode.safeParse({ ...NODE, statusGroup: undefined }).success).toBe(false);
  });

  it('[contracts:links-and-context] the expansion has the center, at most 60 neighbors and the omitted', () => {
    const neighbor = { node: NODE, depth: 1, from: 'TASK-2', relation: 'blocks', category: 'manual' };
    const output = { center: NODE, neighbors: [neighbor], omitted: 0 };
    expect(ExpandContextOutput.parse(output)).toEqual(output);
    expect(ExpandContextOutput.safeParse({ ...output, neighbors: Array.from({ length: CONTEXT_NODES_MAX + 1 }, () => neighbor) }).success).toBe(false);
    expect(ExpandContextInput.parse({ ref: 'TASK-1' }).depth).toBe(1);
  });

  it('[contracts:links-and-context] the task content summary stores checklists, the total of comments and up to 5 comments', () => {
    expect(TaskContentSummary.parse({ checklists: [], fields: [], comments: { total: 0, latest: [] } })).toEqual({ checklists: [], fields: [], comments: { total: 0, latest: [] } });
    expect(TaskContentSummary.safeParse({ checklists: [], fields: [], comments: { total: 0, latest: Array.from({ length: 6 }, () => ({})) } }).success).toBe(false);
  });
});
