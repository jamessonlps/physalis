import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { decidedValues, normalizeGoldenDecision, normalizeListGoldenReview } from './golden.ts';

const CANDIDATE = '019a0000-0000-7000-8000-000000000001';
const KEY = { c: '2026-11-19T12:00:00.123456Z', id: CANDIDATE };

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:golden-rules] pure rules of the golden set queue', () => {
  it('[core:golden-rules] the page: optional state, default limit 25, and the hash that changes with the state', () => {
    const all = normalizeListGoldenReview({});
    expect(all).toMatchObject({ state: null, limit: 25, after: null });
    const pending = normalizeListGoldenReview({ state: 'pending', limit: 10 });
    expect(pending).toMatchObject({ state: 'pending', limit: 10, after: null });
    expect(pending.queryHash).not.toBe(all.queryHash);
    expect(normalizeListGoldenReview({ state: 'pending', cursor: null }).queryHash).toBe(pending.queryHash);
    expect(failureOf(() => normalizeListGoldenReview({ limit: 51 }))).toMatchObject({ kind: 'validation' });
  });

  it('[core:golden-rules] the cursor is tied to the state: another state is cursor_query_mismatch, garbage is invalid_cursor', () => {
    const pending = normalizeListGoldenReview({ state: 'pending' });
    const cursor = encodeCursor(pending.queryHash, KEY);
    expect(normalizeListGoldenReview({ state: 'pending', cursor }).after).toEqual(KEY);
    expect(failureOf(() => normalizeListGoldenReview({ state: 'accepted', cursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(failureOf(() => normalizeListGoldenReview({ cursor }))).toMatchObject({ issues: [{ code: 'cursor_query_mismatch' }] });
    expect(failureOf(() => normalizeListGoldenReview({ state: 'pending', cursor: 'xyz' }))).toMatchObject({ issues: [{ code: 'invalid_cursor' }] });
  });

  it('[core:golden-rules] the decision: the cause only on accept, the note trimmed, the id checked', () => {
    expect(normalizeGoldenDecision(CANDIDATE, { decision: 'accept' })).toEqual({ candidateId: CANDIDATE, decision: 'accept', cause: null, note: null });
    expect(normalizeGoldenDecision(CANDIDATE, { decision: 'accept', cause: 'ranking', note: '  ok ' })).toEqual({ candidateId: CANDIDATE, decision: 'accept', cause: 'ranking', note: 'ok' });
    expect(normalizeGoldenDecision(CANDIDATE, { decision: 'reject', note: 'no' })).toEqual({ candidateId: CANDIDATE, decision: 'reject', cause: null, note: 'no' });
    expect(failureOf(() => normalizeGoldenDecision(CANDIDATE, { decision: 'reject', cause: 'search' }))).toMatchObject({ kind: 'validation' });
    expect(failureOf(() => normalizeGoldenDecision('not-a-uuid', { decision: 'accept' }))).toMatchObject({ kind: 'validation', issues: [{ path: ['candidateId'] }] });
  });

  it('[core:golden-rules] accepting saves the corrected cause (or the current one); rejecting keeps the cause', () => {
    const accept = normalizeGoldenDecision(CANDIDATE, { decision: 'accept' });
    const corrected = normalizeGoldenDecision(CANDIDATE, { decision: 'accept', cause: 'context' });
    const reject = normalizeGoldenDecision(CANDIDATE, { decision: 'reject' });
    expect(decidedValues('search', accept)).toEqual({ state: 'accepted', cause: 'search' });
    expect(decidedValues('search', corrected)).toEqual({ state: 'accepted', cause: 'context' });
    expect(decidedValues('outdated', reject)).toEqual({ state: 'rejected', cause: 'outdated' });
  });
});
