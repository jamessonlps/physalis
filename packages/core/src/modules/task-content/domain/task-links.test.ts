import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { activityDetail } from '../../tasks/domain/task-activity.ts';
import {
  advanceCycleSearch,
  linkEnds,
  normalizeCreateTaskLinkInput,
  normalizeDeleteTaskLinkInput,
  normalizeLinkCandidatesInput,
  pairConflict,
  relationSeenFrom,
  startCycleSearch,
  wouldCycle,
  type BlockEdge,
} from './task-links.ts';

const TASK = '019a0000-0000-7000-8000-000000002001';
const OTHER = '019a0000-0000-7000-8000-000000002002';
const LINK = '019a0000-0000-7000-8000-000000009901';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

const edge = (from: string, to: string): BlockEdge => ({ from, to });
const chain = (...nodes: string[]): BlockEdge[] => nodes.slice(1).map((node, index) => edge(nodes[index] ?? '', node));

describe('task link rules', () => {
  it('[core:link-rules] the ends of each relation: in blocked_by the origin is the other task; in blocks and related, the route\'s', () => {
    expect(linkEnds('blocked_by', TASK, OTHER)).toEqual({ kind: 'blocks', fromItemId: OTHER, toItemId: TASK });
    expect(linkEnds('blocks', TASK, OTHER)).toEqual({ kind: 'blocks', fromItemId: TASK, toItemId: OTHER });
    expect(linkEnds('related', TASK, OTHER)).toEqual({ kind: 'related', fromItemId: TASK, toItemId: OTHER });
  });

  it('[core:link-rules] the stored relation as seen from each end: blocks inverts, related is the same on both sides', () => {
    expect(relationSeenFrom('blocks', TASK, TASK)).toBe('blocks');
    expect(relationSeenFrom('blocks', TASK, OTHER)).toBe('blocked_by');
    expect(relationSeenFrom('related', TASK, TASK)).toBe('related');
    expect(relationSeenFrom('related', TASK, OTHER)).toBe('related');
  });

  it('[core:link-rules] the normalizer refuses a link to itself (self_link on otherTaskId) and invalid ids or relation', () => {
    expect(normalizeCreateTaskLinkInput(TASK, { relation: 'blocks', otherTaskId: OTHER })).toEqual({ taskId: TASK, relation: 'blocks', otherTaskId: OTHER });
    expect(failureOf(() => normalizeCreateTaskLinkInput(TASK, { relation: 'related', otherTaskId: TASK }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['otherTaskId'], code: 'self_link' }],
    });
    expect(failureOf(() => normalizeCreateTaskLinkInput('x', { relation: 'blocks', otherTaskId: OTHER }))).toMatchObject({ kind: 'validation', issues: [{ path: ['taskId'] }] });
    expect(failureOf(() => normalizeCreateTaskLinkInput(TASK, { relation: 'blocks', otherTaskId: 'TASK-2' }))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['otherTaskId'] }],
    });
    expect(failureOf(() => normalizeCreateTaskLinkInput(TASK, { relation: 'x', otherTaskId: OTHER }))).toMatchObject({ kind: 'validation', issues: [{ path: ['relation'] }] });
    expect(normalizeDeleteTaskLinkInput(TASK, LINK)).toEqual({ taskId: TASK, linkId: LINK });
    expect(failureOf(() => normalizeDeleteTaskLinkInput(TASK, 'x'))).toMatchObject({ kind: 'validation', issues: [{ path: ['linkId'] }] });
    expect(failureOf(() => normalizeDeleteTaskLinkInput('x', LINK))).toMatchObject({ kind: 'validation', issues: [{ path: ['taskId'] }] });
  });

  it('[core:link-rules] the candidates normalizer trims, lowercases the term and finds the ref it writes', () => {
    expect(normalizeLinkCandidatesInput({})).toEqual({ term: null, ref: null, limit: 100 });
    expect(normalizeLinkCandidatesInput({ q: '   ', limit: 5 })).toEqual({ term: null, ref: null, limit: 5 });
    expect(normalizeLinkCandidatesInput({ q: '  Résumé March ' })).toEqual({ term: 'résumé march', ref: null, limit: 100 });
    expect(normalizeLinkCandidatesInput({ q: ' task-12 ' })).toEqual({ term: 'task-12', ref: 'TASK-12', limit: 100 });
    expect(failureOf(() => normalizeLinkCandidatesInput({ q: 'a\u0000b' }))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'invalid_character' }] });
    expect(failureOf(() => normalizeLinkCandidatesInput({ limit: 501 }))).toMatchObject({ kind: 'validation' });
  });

  it('[core:link-rules] wouldCycle: a cycle of two, of several hops and of a long chain', () => {
    expect(wouldCycle(chain('a', 'b'), 'b', 'a')).toBe('cycle');
    expect(wouldCycle(chain('b', 'c', 'a'), 'a', 'b')).toBe('cycle');
    const nodes = Array.from({ length: 60 }, (_, index) => `n${String(index)}`);
    expect(wouldCycle(chain(...nodes), 'n0', 'n59')).toBe('free');
    expect(wouldCycle(chain(...nodes), 'n59', 'n0')).toBe('cycle');
    expect(wouldCycle([], 'a', 'a')).toBe('cycle');
  });

  it('[core:link-rules] wouldCycle: the diamond and chains that only meet are not a cycle', () => {
    const diamond = [edge('top', 'left'), edge('top', 'right'), edge('left', 'bottom'), edge('right', 'bottom')];
    expect(wouldCycle(diamond, 'top', 'bottom')).toBe('free');
    expect(wouldCycle(diamond, 'left', 'right')).toBe('free');
    expect(wouldCycle(diamond, 'bottom', 'top')).toBe('cycle');
    expect(wouldCycle(chain('a', 'b'), 'a', 'c')).toBe('free');
    expect(wouldCycle(chain('b', 'c'), 'x', 'b')).toBe('free');
  });

  it('[core:link-rules] wouldCycle passes through a node visited only once and stops at the ceiling of visited tasks', () => {
    const wide = Array.from({ length: 6 }, (_, index) => edge('root', `leaf${String(index)}`));
    expect(wouldCycle(wide, 'far', 'root', 100)).toBe('free');
    expect(wouldCycle(wide, 'far', 'root', 5)).toBe('limit');
    const loop = [edge('a', 'b'), edge('b', 'a')];
    expect(wouldCycle(loop, 'out', 'a')).toBe('free');
  });

  it('[core:link-rules] the level search returns the next level, the cycle or the end', () => {
    const start = startCycleSearch('b');
    expect(start).toEqual({ frontier: ['b'], visited: new Set(['b']) });
    const next = advanceCycleSearch(start, 'a', [edge('b', 'c'), edge('b', 'c'), edge('b', 'd')]);
    expect(next).toEqual({ kind: 'next', search: { frontier: ['c', 'd'], visited: new Set(['b', 'c', 'd']) } });
    expect(advanceCycleSearch(start, 'a', [edge('b', 'a')])).toEqual({ kind: 'cycle' });
    expect(advanceCycleSearch(start, 'a', [])).toEqual({ kind: 'free' });
    expect(advanceCycleSearch(start, 'a', [edge('b', 'b')])).toEqual({ kind: 'free' });
  });

  it('[core:link-rules] the pair already linked: repeated, opposite, related in both directions, and blocks coexists with related', () => {
    const blocks = linkEnds('blocks', TASK, OTHER);
    expect(pairConflict(blocks, [])).toBeNull();
    expect(pairConflict(blocks, [linkEnds('blocks', TASK, OTHER)])).toBe('already_linked');
    expect(pairConflict(linkEnds('blocked_by', TASK, OTHER), [linkEnds('blocks', TASK, OTHER)])).toBe('opposite_link');
    expect(pairConflict(blocks, [linkEnds('blocked_by', TASK, OTHER)])).toBe('opposite_link');
    const related = linkEnds('related', TASK, OTHER);
    expect(pairConflict(related, [linkEnds('related', OTHER, TASK)])).toBe('already_linked');
    expect(pairConflict(related, [linkEnds('related', TASK, OTHER)])).toBe('already_linked');
    expect(pairConflict(related, [linkEnds('blocks', TASK, OTHER)])).toBeNull();
    expect(pairConflict(blocks, [linkEnds('related', TASK, OTHER)])).toBeNull();
  });

  it('[core:link-rules] the link activity detail comes from after (add_link) or before (remove_link)', () => {
    const payload = { linkId: LINK, relation: 'blocked_by', ref: 'TASK-2' };
    expect(activityDetail('add_link', null, payload)).toEqual({ kind: 'link', ...payload, otherKind: 'task' });
    expect(activityDetail('remove_link', payload, null)).toEqual({ kind: 'link', ...payload, otherKind: 'task' });
    expect(() => activityDetail('add_link', null, { linkId: LINK, relation: 'x', ref: 'TASK-2' })).toThrow();
  });
});
