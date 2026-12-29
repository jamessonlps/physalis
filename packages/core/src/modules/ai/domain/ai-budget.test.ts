import { DomainFailure } from '../../../shared/domain/index.ts';
import { describe, expect, it } from 'vitest';
import {
  AI_FALLBACK_TIME_ZONE,
  aiDayOf,
  aiResetsAt,
  chargedMicros,
  normalizeReleaseInput,
  normalizeReserveInput,
  normalizeSettleInput,
  normalizeSpaceAiPolicy,
  policyAllows,
  refusalReason,
  reservationExpiresAt,
  uniqueSpaceIds,
} from './ai-budget.ts';

const SPACE_A = '019a0000-0000-7000-8000-00000000a001';
const SPACE_B = '019a0000-0000-7000-8000-00000000a002';
const CALL = '019a0000-0000-7000-8000-00000000c001';

const RESERVE = {
  callId: CALL,
  provider: 'anthropic',
  providerKind: 'cloud',
  model: 'a-model',
  feature: 'chat',
  estimateMicros: 1200,
  scopeSpaceIds: [SPACE_A, SPACE_A, SPACE_B],
  limitMicros: 5_000_000,
  maxInFlight: 3,
  expiresInSeconds: 180,
};

function validationPaths(work: () => unknown): string[] {
  try {
    work();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues.map((issue) => issue.path.join('.'));
    throw error;
  }
  throw new Error('should refuse');
}

describe('the AI budget day', () => {
  it('[core:ai-budget-day] is the local date in the time zone of the owner: at 23:30 local it is still the local day, not the UTC day', () => {
    const lateEvening = new Date('2026-11-17T02:30:00Z');
    expect(aiDayOf(lateEvening, 'America/Sao_Paulo')).toBe('2026-11-16');
    expect(aiDayOf(lateEvening, 'UTC')).toBe('2026-11-17');
    expect(aiResetsAt(lateEvening, 'America/Sao_Paulo').toISOString()).toBe('2026-11-17T03:00:00.000Z');
  });

  it('[core:ai-budget-day] at the local day rollover the day changes and `resetsAt` moves to the next midnight', () => {
    expect(aiDayOf(new Date('2026-11-17T02:59:59.999Z'), 'America/Sao_Paulo')).toBe('2026-11-16');
    const midnight = new Date('2026-11-17T03:00:00Z');
    expect(aiDayOf(midnight, 'America/Sao_Paulo')).toBe('2026-11-17');
    expect(aiResetsAt(midnight, 'America/Sao_Paulo').toISOString()).toBe('2026-11-18T03:00:00.000Z');
    expect(aiResetsAt(new Date('2026-12-31T12:00:00Z'), 'UTC').toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('[core:ai-budget-day] in a daylight saving time zone the day can have 23 or 25 hours, and the midnight that does not exist moves to after the gap', () => {
    const springDay = new Date('2026-03-08T12:00:00Z');
    expect(aiDayOf(springDay, 'America/New_York')).toBe('2026-03-08');
    expect(aiResetsAt(springDay, 'America/New_York').toISOString()).toBe('2026-03-09T04:00:00.000Z');
    const fallDay = new Date('2026-11-01T12:00:00Z');
    expect(aiResetsAt(fallDay, 'America/New_York').toISOString()).toBe('2026-11-02T05:00:00.000Z');
    const beforeGap = new Date('2026-03-07T12:00:00Z');
    expect(aiDayOf(beforeGap, 'America/Havana')).toBe('2026-03-07');
    expect(aiResetsAt(beforeGap, 'America/Havana').toISOString()).toBe('2026-03-08T05:00:00.000Z');
  });

  it('[core:ai-budget-day] the fallback time zone is the one for America/Sao_Paulo, the same default as the profile', () => {
    expect(AI_FALLBACK_TIME_ZONE).toBe('America/Sao_Paulo');
  });
});

describe('the AI privacy policy', () => {
  const allowed = { spaceId: SPACE_A, aiPolicy: 'allowed' } as const;
  const localOnly = { spaceId: SPACE_B, aiPolicy: 'local_only' } as const;

  it('[core:ai-policy-rule] the cloud refuses any `local_only` space in the scope', () => {
    expect(policyAllows('cloud', [localOnly])).toBe(false);
    expect(policyAllows('cloud', [allowed, localOnly])).toBe(false);
    expect(policyAllows('cloud', [allowed])).toBe(true);
  });

  it('[core:ai-policy-rule] the local provider accepts everything, and the empty scope too', () => {
    expect(policyAllows('local', [allowed, localOnly])).toBe(true);
    expect(policyAllows('cloud', [])).toBe(true);
    expect(policyAllows('local', [])).toBe(true);
  });

  it('[core:ai-policy-rule] the policy request validates the space and the value, with only the paths in the error', () => {
    expect(normalizeSpaceAiPolicy(SPACE_A, { aiPolicy: 'local_only' })).toEqual({ spaceId: SPACE_A, aiPolicy: 'local_only' });
    expect(validationPaths(() => normalizeSpaceAiPolicy('not-a-uuid', { aiPolicy: 'allowed' }))).toEqual(['spaceId']);
    expect(validationPaths(() => normalizeSpaceAiPolicy(SPACE_A, { aiPolicy: 'everything' }))).toEqual(['aiPolicy']);
  });
});

describe('the budget math', () => {
  it('[core:ai-budget-math] the refusal is for the ceiling when the spend does not fit, and for calls only when the spend fits', () => {
    const counters = { limitMicros: 1000, reservedMicros: 400, spentMicros: 500, inFlight: 3, maxInFlight: 3 };
    expect(refusalReason(counters, 101)).toBe('ai_daily_limit');
    expect(refusalReason(counters, 100)).toBe('ai_too_many_calls');
    expect(refusalReason({ ...counters, inFlight: 1 }, 1001)).toBe('ai_daily_limit');
  });

  it('[core:ai-budget-math] the settlement adds at most what was reserved', () => {
    expect(chargedMicros(300, 500)).toBe(300);
    expect(chargedMicros(900, 500)).toBe(500);
    expect(chargedMicros(0, 500)).toBe(0);
  });

  it('[core:ai-budget-math] the reservation expires after the requested seconds', () => {
    expect(reservationExpiresAt(new Date('2026-11-17T10:00:00.000Z'), 180).toISOString()).toBe('2026-11-17T10:03:00.000Z');
  });

  it('[core:ai-budget-math] the reservation request removes repeated spaces and refuses the wrong format', () => {
    expect(uniqueSpaceIds([SPACE_B, SPACE_A, SPACE_B])).toEqual([SPACE_B, SPACE_A]);
    expect(normalizeReserveInput(RESERVE).scopeSpaceIds).toEqual([SPACE_A, SPACE_B]);
    expect(validationPaths(() => normalizeReserveInput({ ...RESERVE, estimateMicros: -1 }))).toEqual(['estimateMicros']);
  });

  it('[core:ai-budget-math] the settlement and the release validate the fields', () => {
    expect(normalizeSettleInput({ costMicros: 1, inputTokens: 2, outputTokens: 3 })).toEqual({ costMicros: 1, inputTokens: 2, outputTokens: 3 });
    expect(validationPaths(() => normalizeSettleInput({ costMicros: 1, inputTokens: 2 }))).toEqual(['outputTokens']);
    expect(normalizeReleaseInput({ errorCode: 'timeout' })).toEqual({ errorCode: 'timeout' });
    expect(validationPaths(() => normalizeReleaseInput({ errorCode: 'Timeout!' }))).toEqual(['errorCode']);
  });
});
