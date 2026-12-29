import { afterEach, describe, expect, it } from 'vitest';

import { decideGoldenSimulated, getGoldenCandidates, goldenTab, resetGolden, subscribeGolden } from './golden-store';

const DECIDED_AT = '2026-10-27T12:00:00.000Z';

afterEach(() => {
  resetGolden();
});

describe('[web:golden-mock] the golden set queue in simulated mode', () => {
  it('[web:golden-mock] starts with three pending and one accepted, each tab from the newest to the oldest', () => {
    resetGolden(() => DECIDED_AT);
    const pending = goldenTab(getGoldenCandidates(), 'pending');
    expect(pending.pendingCount).toBe(3);
    expect(pending.items.map((item) => item.id)).toEqual(['golden-1', 'golden-2', 'golden-3']);
    expect(goldenTab(getGoldenCandidates(), 'accepted').items.map((item) => item.id)).toEqual(['golden-4']);
    expect(goldenTab(getGoldenCandidates(), 'rejected').items).toEqual([]);
  });

  it('[web:golden-mock] accepting saves the cause and the trimmed note; refusing keeps the cause; notifies whoever listens', () => {
    resetGolden(() => DECIDED_AT);
    let calls = 0;
    const stop = subscribeGolden(() => {
      calls += 1;
    });
    expect(decideGoldenSimulated('golden-1', { decision: 'accept', cause: 'context', note: '  context was missing  ' })).toEqual({ ok: true });
    expect(decideGoldenSimulated('golden-2', { decision: 'reject', note: ' ' })).toEqual({ ok: true });
    stop();
    expect(calls).toBe(2);
    const accepted = goldenTab(getGoldenCandidates(), 'accepted');
    expect(accepted.pendingCount).toBe(1);
    expect(accepted.items[0]).toMatchObject({ id: 'golden-1', state: 'accepted', cause: 'context', suggestedCause: 'ranking', note: 'context was missing', decidedAt: DECIDED_AT });
    expect(goldenTab(getGoldenCandidates(), 'rejected').items[0]).toMatchObject({ id: 'golden-2', state: 'rejected', cause: 'search', note: null });
  });

  it('[web:golden-mock] an already decided one gives decided, one that does not exist gives not-found, and nothing changes', () => {
    const before = getGoldenCandidates();
    expect(decideGoldenSimulated('golden-4', { decision: 'reject', note: '' })).toEqual({ ok: false, reason: 'decided' });
    expect(decideGoldenSimulated('golden-9', { decision: 'reject', note: '' })).toEqual({ ok: false, reason: 'not-found' });
    expect(getGoldenCandidates()).toBe(before);
    expect(decideGoldenSimulated('golden-3', { decision: 'reject', note: '' })).toEqual({ ok: true });
    expect(Date.parse(goldenTab(getGoldenCandidates(), 'rejected').items[0]?.decidedAt ?? '')).not.toBeNaN();
  });
});

describe('[web:golden-wired] the golden set queue in both modes', () => {
  it('[web:golden-wired] the "Golden set" address exists in both modes, and both sets of hooks have the queue', async () => {
    const { isPathInScope } = await import('../../api/data-mode');
    for (const mode of ['api', 'mock'] as const) {
      expect(isPathInScope(mode, '/settings/golden-set')).toBe(true);
    }
    const { mockHooks } = await import('../mock-hooks');
    const { apiHooks } = await import('../api-hooks');
    for (const hooks of [mockHooks, apiHooks]) {
      expect(hooks.useGoldenReview).toHaveLength(1);
      expect(typeof hooks.useGoldenReviewActions).toBe('function');
    }
  });
});
