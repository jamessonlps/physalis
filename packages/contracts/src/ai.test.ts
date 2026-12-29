import { describe, expect, it } from 'vitest';
import {
  AI_POLICIES,
  AI_PROVIDER_IDS,
  AiProviderInfo,
  AiUsageToday,
  ListAiPoliciesOutput,
  ListAiProvidersOutput,
  ReleaseAiCallInput,
  ReserveAiCallInput,
  SET_SPACE_AI_POLICY_OPERATION,
  SetSpaceAiPolicyInput,
  SettleAiCallInput,
} from './index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001001';
const CALL = '019a0000-0000-7000-8000-000000009001';
const WHEN = '2026-11-17T03:00:00.000Z';

const BUDGET = { day: '2026-11-16', limitMicros: 5_000_000, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: WHEN };
const PROVIDER = {
  id: 'fake',
  name: 'Fake provider',
  kind: 'cloud',
  unavailable: null,
  credential: null,
  models: [{ id: 'fake-chat', name: 'Fake', description: 'Fixed responses, no network.', purpose: 'chat' }],
  budget: BUDGET,
};
const RESERVE = {
  callId: CALL,
  provider: 'anthropic',
  providerKind: 'cloud',
  model: 'a-model',
  feature: 'chat',
  estimateMicros: 1200,
  scopeSpaceIds: [SPACE],
  limitMicros: 5_000_000,
  maxInFlight: 3,
  expiresInSeconds: 180,
};

describe('AI contracts', () => {
  it('[contracts:ai] the policies, the provider ids and the operation have the agreed values', () => {
    expect(AI_POLICIES).toEqual(['allowed', 'local_only']);
    expect(AI_PROVIDER_IDS).toEqual(['anthropic', 'openai', 'google', 'ollama', 'fake', 'fake_local']);
    expect(SET_SPACE_AI_POLICY_OPERATION).toBe('set_space_ai_policy');
    expect(SetSpaceAiPolicyInput.parse({ aiPolicy: 'local_only' })).toEqual({ aiPolicy: 'local_only' });
    expect(SetSpaceAiPolicyInput.safeParse({ aiPolicy: 'everything' }).success).toBe(false);
    expect(SetSpaceAiPolicyInput.safeParse({ aiPolicy: 'allowed', extra: 1 }).success).toBe(false);
  });

  it('[contracts:ai] the provider list is strict: no extra field (no key) and with the reason for unavailability', () => {
    const brainAbilities = { editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: false };
    const list = { providers: [PROVIDER], mode: 'fake', secretsKey: 'missing', appModels: { cloud: { ref: null, source: null }, local: { ref: null, source: null } }, brainAbilities };
    expect(ListAiProvidersOutput.parse(list)).toEqual(list);
    expect(ListAiProvidersOutput.safeParse({ providers: [PROVIDER] }).success).toBe(false);
    expect(ListAiProvidersOutput.safeParse({ ...list, brainAbilities: undefined }).success).toBe(false);
    expect(AiProviderInfo.parse({ ...PROVIDER, id: 'ollama', kind: 'local', unavailable: 'missing_url' }).unavailable).toBe('missing_url');
    expect(AiProviderInfo.safeParse({ ...PROVIDER, apiKey: 'secret' }).success).toBe(false);
    expect(AiProviderInfo.safeParse({ ...PROVIDER, unavailable: 'broken' }).success).toBe(false);
    expect(AiProviderInfo.safeParse({ ...PROVIDER, id: 'fake-local' }).success).toBe(false);
    expect(AiProviderInfo.safeParse({ ...PROVIDER, budget: { ...BUDGET, spentMicros: -1 } }).success).toBe(false);
    expect(AiProviderInfo.safeParse({ ...PROVIDER, budget: { ...BUDGET, maxInFlight: 0 } }).success).toBe(false);
    expect(AiProviderInfo.safeParse({ ...PROVIDER, budget: { ...BUDGET, day: '16/11/2026' } }).success).toBe(false);
  });

  it('[contracts:ai] the space policies and the usage of the day accept the right format and refuse the wrong one', () => {
    const policies = { spaces: [{ spaceId: SPACE, name: 'Personal', aiPolicy: 'local_only' }] };
    expect(ListAiPoliciesOutput.parse(policies)).toEqual(policies);
    expect(ListAiPoliciesOutput.safeParse({ spaces: [{ spaceId: 'x', name: 'Personal', aiPolicy: 'allowed' }] }).success).toBe(false);
    const perProvider = { day: BUDGET.day, limitMicros: BUDGET.limitMicros, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3 };
    const today = { day: '2026-11-16', resetsAt: WHEN, budgets: [{ ...perProvider, provider: 'openai' }] };
    expect(AiUsageToday.parse(today)).toEqual(today);
    expect(AiUsageToday.safeParse({ ...today, budgets: [{ ...perProvider }] }).success).toBe(false);
  });

  it('[contracts:ai] the reservation request validates the scope, the limits and the feature code', () => {
    expect(ReserveAiCallInput.parse(RESERVE)).toEqual(RESERVE);
    expect(ReserveAiCallInput.parse({ ...RESERVE, scopeSpaceIds: [] }).scopeSpaceIds).toEqual([]);
    for (const bad of [
      { callId: 'x' },
      { provider: 'mistral' },
      { feature: 'Chat' },
      { estimateMicros: 1.5 },
      { estimateMicros: -1 },
      { maxInFlight: 0 },
      { expiresInSeconds: 0 },
      { scopeSpaceIds: ['x'] },
      { scopeSpaceIds: new Array<string>(201).fill(SPACE) },
      { model: '' },
      { text: 'content' },
    ]) {
      expect(ReserveAiCallInput.safeParse({ ...RESERVE, ...bad }).success).toBe(false);
    }
  });

  it('[contracts:ai] the settlement carries the cost and integer tokens, and the release a code', () => {
    expect(SettleAiCallInput.parse({ costMicros: 10, inputTokens: 5, outputTokens: 7 })).toEqual({ costMicros: 10, inputTokens: 5, outputTokens: 7 });
    expect(SettleAiCallInput.safeParse({ costMicros: 10, inputTokens: 5 }).success).toBe(false);
    expect(SettleAiCallInput.safeParse({ costMicros: 1.2, inputTokens: 5, outputTokens: 1 }).success).toBe(false);
    expect(ReleaseAiCallInput.parse({ errorCode: 'reservation_expired' })).toEqual({ errorCode: 'reservation_expired' });
    expect(ReleaseAiCallInput.safeParse({ errorCode: 'Failed: key sk-123' }).success).toBe(false);
  });
});
