import { it, expect, describe } from 'vitest';

import type { PlanDecisionResult } from '../endpoints/plans';
import { planDecisionNotice } from './plans';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[web-api:plans-decision-notices] the notice for each decision', () => {
  const ok = (state: Extract<PlanDecisionResult, { ok: true }>['state'], changed = true): PlanDecisionResult => ({ ok: true, state, changed });

  it('[web-api:plans-decision-notices] approve: applied, conflict, expired and failure, each with its tone and text', () => {
    expect(planDecisionNotice('approve', ok('applied'))).toEqual({ tone: 'success', title: 'Plan applied', description: 'All operations were applied.', traceId: null });
    expect(planDecisionNotice('approve', ok('conflict'))).toEqual({
      tone: 'error',
      title: 'Revision conflict',
      description: 'A task changed after the plan. Nothing was applied.',
      traceId: null,
    });
    expect(planDecisionNotice('approve', ok('expired'))).toEqual({
      tone: 'error',
      title: 'The plan expired',
      description: 'Nothing was changed. Ask the agent for a new plan.',
      traceId: null,
    });
    expect(planDecisionNotice('approve', ok('failed'))).toEqual({
      tone: 'error',
      title: "Couldn't apply the plan",
      description: 'Nothing was changed. The reason is on the plan page.',
      traceId: null,
    });
  });

  it('[web-api:plans-decision-notices] refuse: "Plan rejected"; the expired plan warns about the expiry', () => {
    expect(planDecisionNotice('reject', ok('rejected'))).toEqual({ tone: 'info', title: 'Plan rejected', description: 'Nothing was changed.', traceId: null });
    expect(planDecisionNotice('reject', ok('expired'))).toMatchObject({ tone: 'error', title: 'The plan expired' });
  });

  it('[web-api:plans-decision-notices] changed false (another tab decided first) makes it read the result, when approving and when refusing, in any state except expired', () => {
    const already = { tone: 'info', title: 'The plan was already decided', description: 'See the result on the page.', traceId: null };
    for (const state of ['applied', 'rejected', 'conflict', 'failed', 'pending'] as const) {
      expect(planDecisionNotice('approve', ok(state, false)), state).toEqual(already);
      expect(planDecisionNotice('reject', ok(state, false)), state).toEqual(already);
    }
    expect(planDecisionNotice('approve', ok('expired', false))).toMatchObject({ title: 'The plan expired' });
    for (const state of ['pending', 'rejected'] as const) expect(planDecisionNotice('approve', ok(state))).toEqual(already);
  });

  it('[web-api:plans-decision-notices] the plan that disappeared and the network or 5xx failure (no sentence, only the trace)', () => {
    expect(planDecisionNotice('approve', { ok: false, reason: 'not-found' })).toEqual({
      tone: 'error',
      title: "The plan isn't available anymore",
      description: 'Go back to Approvals.',
      traceId: null,
    });
    expect(planDecisionNotice('reject', { ok: false, reason: 'not-found' })).toMatchObject({ title: "The plan isn't available anymore" });
    expect(planDecisionNotice('approve', { ok: false, reason: 'failed', traceId: TRACE })).toEqual({
      tone: 'error',
      title: "Couldn't record your decision",
      description: null,
      traceId: TRACE,
    });
    expect(planDecisionNotice('reject', { ok: false, reason: 'failed', traceId: null })).toEqual({
      tone: 'error',
      title: "Couldn't record your decision",
      description: null,
      traceId: null,
    });
  });
});
