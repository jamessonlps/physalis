import { describe, expect, it } from 'vitest';

import { CHAT_FEEDBACK_REASON_LABEL, CHAT_FEEDBACK_REASONS } from '#lib/chat';
import { formatDateTime } from '#lib/format';
import {
  GOLDEN_CAUSE_LABEL,
  GOLDEN_CAUSES,
  GOLDEN_EMPTY,
  GOLDEN_REVIEW_STATES,
  GOLDEN_TAB_LABEL,
  goldenCauseOptionLabel,
  goldenDecidedText,
  goldenDecisionErrorText,
  goldenPendingSummary,
  goldenReasonText,
  suggestedGoldenCause,
  unsupportedClaimsText,
} from '#lib/golden';

describe('[ui:golden-texts] texts of the golden set queue', () => {
  it('[ui:golden-texts] each reason suggests a different cause, and no reason means "Other"', () => {
    const causes = CHAT_FEEDBACK_REASONS.map((reason) => suggestedGoldenCause(reason));
    expect(causes).toEqual(['search', 'ranking', 'context', 'reasoning', 'outdated', 'other']);
    expect(new Set(causes).size).toBe(GOLDEN_CAUSES.length);
    expect(suggestedGoldenCause(null)).toBe('other');
    for (const reason of CHAT_FEEDBACK_REASONS) expect(goldenCauseOptionLabel(suggestedGoldenCause(reason), 'other')).toContain(CHAT_FEEDBACK_REASON_LABEL[reason].slice(1));
  });

  it('[ui:golden-texts] the cause options state the reason and mark the suggested one', () => {
    expect(goldenCauseOptionLabel('ranking', 'ranking')).toBe('Ranking (cited the wrong item), suggested');
    expect(goldenCauseOptionLabel('search', 'ranking')).toBe("Search (didn't find something that exists)");
    expect(GOLDEN_CAUSES.map((cause) => GOLDEN_CAUSE_LABEL[cause])).toEqual(['Search', 'Ranking', 'Context', 'Reasoning', 'Outdated data', 'Other']);
  });

  it('[ui:golden-texts] tabs, empty states, counts and unsourced claims use the right plural', () => {
    expect(GOLDEN_REVIEW_STATES.map((state) => GOLDEN_TAB_LABEL[state])).toEqual(['Pending', 'Accepted', 'Rejected']);
    expect(GOLDEN_EMPTY.pending.title).toBe('Nothing to review');
    expect(goldenPendingSummary(0)).toBe('Nothing to review');
    expect(goldenPendingSummary(1)).toBe('1 answer to review');
    expect(goldenPendingSummary(12)).toBe('12 answers to review');
    expect(unsupportedClaimsText(0)).toBeNull();
    expect(unsupportedClaimsText(1)).toBe('1 claim with no source');
    expect(unsupportedClaimsText(3)).toBe('3 claims with no source');
  });

  it('[ui:golden-texts] who decided, the reason and the decision errors', () => {
    expect(goldenDecidedText({ state: 'pending', decidedAt: null })).toBeNull();
    expect(goldenDecidedText({ state: 'accepted', decidedAt: null })).toBeNull();
    const at = '2026-11-12T08:20:00-03:00';
    expect(goldenDecidedText({ state: 'accepted', decidedAt: at })).toBe(`Accepted by you on ${formatDateTime(at)}`);
    expect(goldenDecidedText({ state: 'rejected', decidedAt: at })).toBe(`Rejected by you on ${formatDateTime(at)}`);
    expect(goldenReasonText(null)).toBe('No reason given');
    expect(goldenReasonText('outdated')).toBe('The information is out of date');
    expect(goldenDecisionErrorText('decided')).toContain('was already decided');
    expect(goldenDecisionErrorText('not-found')).toContain('is no longer in the queue');
    expect(goldenDecisionErrorText('failed')).toBe("Couldn't save the decision. Nothing was changed. Try again.");
    expect(goldenDecisionErrorText('failed', 'abc')).toBe("Couldn't save the decision. Nothing was changed. Try again. Trace ID: abc");
  });
});
