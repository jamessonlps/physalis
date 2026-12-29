import { describe, expect, it } from 'vitest';

import {
  AI_PROVIDER_KIND_LABEL,
  aiBudgetExhausted,
  aiBudgetSummary,
  aiBudgetTone,
  aiBudgetUsedRatio,
  aiCredentialRemovable,
  aiCredentialRemoveText,
  aiCredentialSetLabel,
  aiCredentialStatus,
  aiModelChoiceGroups,
  aiModelChoiceKey,
  aiModelSelection,
  aiModelSourceText,
  aiUnavailableText,
  formatUsdMicros,
  sameAiModelRef,
  type AiBudgetToday,
  type AiCredentialItem,
  type AiModelSlotItem,
} from '#lib/ai-settings';

const budget = (patch: Partial<AiBudgetToday> = {}): AiBudgetToday => ({
  day: '2026-11-17',
  limitMicros: 5_000_000,
  spentMicros: 420_000,
  reservedMicros: 0,
  calls: 12,
  inFlight: 0,
  maxInFlight: 3,
  resetsAt: '2026-11-18T03:00:00.000Z',
  ...patch,
});

describe('AI in the settings', () => {
  it('formats micro-dollars with more digits only below one cent', () => {
    expect(formatUsdMicros(0)).toBe('$0.00');
    expect(formatUsdMicros(5_000_000)).toBe('$5.00');
    expect(formatUsdMicros(420_000)).toBe('$0.42');
    expect(formatUsdMicros(10_000)).toBe('$0.01');
    expect(formatUsdMicros(700)).toBe('$0.0007');
    expect(formatUsdMicros(9_999)).toBe('$0.0100');
    expect(formatUsdMicros(1_234_567_000)).toBe('$1,234.57');
  });

  it('the budget phrase brings the spend, the cap, the calls in the singular or the plural, and the return at midnight', () => {
    expect(aiBudgetSummary(budget())).toBe('$0.42 of $5.00 today · 12 calls · resets at midnight');
    expect(aiBudgetSummary(budget({ calls: 1, spentMicros: 0 }))).toBe('$0.00 of $5.00 today · 1 call · resets at midnight');
    expect(aiBudgetSummary(budget({ calls: 0 }))).toContain('0 calls');
  });

  it('the bar uses the spend and the reserved amount: normal, warning from 80%, and red at the cap', () => {
    expect(aiBudgetUsedRatio(budget())).toBeCloseTo(0.084, 5);
    expect(aiBudgetTone(budget())).toBe('default');
    expect(aiBudgetTone(budget({ spentMicros: 3_000_000, reservedMicros: 1_000_000 }))).toBe('warning');
    expect(aiBudgetTone(budget({ spentMicros: 3_999_999 }))).toBe('default');
    expect(aiBudgetTone(budget({ spentMicros: 4_000_000 }))).toBe('warning');
    expect(aiBudgetTone(budget({ spentMicros: 5_000_000 }))).toBe('danger');
    expect(aiBudgetTone(budget({ spentMicros: 4_900_000, reservedMicros: 100_000 }))).toBe('danger');
    expect(aiBudgetExhausted(budget({ spentMicros: 5_000_000 }))).toBe(true);
    expect(aiBudgetExhausted(budget())).toBe(false);
  });

  it('a zero cap counts as used up, and the ratio never goes above 1', () => {
    expect(aiBudgetUsedRatio(budget({ limitMicros: 0, spentMicros: 0 }))).toBe(1);
    expect(aiBudgetExhausted(budget({ limitMicros: 0, spentMicros: 0 }))).toBe(true);
    expect(aiBudgetUsedRatio(budget({ spentMicros: 9_000_000 }))).toBe(1);
  });

  it('each unavailability reason has its own phrase, and the unknown one has the generic phrase', () => {
    expect(aiUnavailableText('missing_key')).toBe("This provider's key is missing");
    expect(aiUnavailableText('missing_url')).toBe('The Ollama address is missing');
    expect(aiUnavailableText('unreadable_key')).toBe("The saved key for this provider can't be read");
    expect(aiUnavailableText('other_thing')).toBe("This provider isn't available on the server");
    expect(AI_PROVIDER_KIND_LABEL).toEqual({ cloud: 'Cloud', local: 'Local' });
  });
});

const credential = (patch: Partial<AiCredentialItem> = {}): AiCredentialItem => ({
  kind: 'key',
  state: 'configured',
  source: 'workspace',
  setAt: '2026-11-21T15:30:00.000Z',
  ...patch,
});

describe('key of each provider', () => {
  it('[ui:ai-key-state] the state phrase says where the key comes from, with the date it was added in the Brazilian format', () => {
    expect(aiCredentialStatus(credential())).toEqual({ text: 'Key added on Nov 21, 2026', hint: null });
    expect(aiCredentialStatus(credential({ source: 'environment', setAt: null }))).toEqual({ text: 'Key from the server environment', hint: null });
    expect(aiCredentialStatus(credential({ state: 'missing', source: null, setAt: null }))).toEqual({ text: 'No key', hint: null });
    expect(aiCredentialStatus(credential({ state: 'unreadable' }))).toEqual({
      text: "The saved key can't be read",
      hint: 'Add the key again or remove the saved one.',
    });
    expect(aiCredentialStatus(credential({ setAt: null }))).toEqual({ text: 'Key added', hint: null });
  });

  it('[ui:ai-key-state] Ollama speaks of an address, not of a key', () => {
    const url = (patch: Partial<AiCredentialItem> = {}) => credential({ kind: 'url', ...patch });
    expect(aiCredentialStatus(url())).toEqual({ text: 'Address added on Nov 21, 2026', hint: null });
    expect(aiCredentialStatus(url({ source: 'environment', setAt: null }))).toEqual({ text: 'Address from the server environment', hint: null });
    expect(aiCredentialStatus(url({ state: 'missing', source: null, setAt: null }))).toEqual({ text: 'No address', hint: null });
    expect(aiCredentialStatus(url({ state: 'unreadable' }))).toEqual({
      text: "The saved address can't be read",
      hint: 'Add the address again or remove the saved one.',
    });
    expect(aiCredentialStatus(url({ setAt: null }))).toEqual({ text: 'Address added', hint: null });
  });

  it('[ui:ai-key-state] removing only applies to the key stored here or to the unreadable one, and the button label follows the state', () => {
    expect(aiCredentialRemovable(credential())).toBe(true);
    expect(aiCredentialRemovable(credential({ state: 'unreadable', source: null }))).toBe(true);
    expect(aiCredentialRemovable(credential({ source: 'environment', setAt: null }))).toBe(false);
    expect(aiCredentialRemovable(credential({ state: 'missing', source: null, setAt: null }))).toBe(false);
    expect(aiCredentialSetLabel(credential())).toBe('Replace key');
    expect(aiCredentialSetLabel(credential({ state: 'missing', source: null }))).toBe('Add key');
    expect(aiCredentialSetLabel(credential({ kind: 'url', state: 'unreadable' }))).toBe('Add address');
    expect(aiCredentialSetLabel(credential({ kind: 'url' }))).toBe('Replace address');
    expect(aiCredentialSetLabel(credential({ source: 'environment', setAt: null }))).toBe('Add key');
  });

  it('[ui:ai-key-state] the remove dialog says it goes back to the environment, if there is one', () => {
    expect(aiCredentialRemoveText(credential(), 'Claude')).toBe(
      'The saved key for Claude is deleted. If the server environment has a key for this provider, the app goes back to using it; if not, Claude is unavailable until you add another one.',
    );
    expect(aiCredentialRemoveText(credential({ kind: 'url' }), 'Ollama')).toContain('The saved address for Ollama is deleted.');
  });
});

const slot = (patch: Partial<AiModelSlotItem> = {}): AiModelSlotItem => ({
  value: null,
  source: null,
  options: [
    { providerId: 'anthropic', modelId: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', providerName: 'Claude', available: true },
    { providerId: 'google', modelId: 'gemini-4-neon', label: 'Gemini 4 Neon', providerName: 'Gemini', available: false },
    { providerId: 'anthropic', modelId: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', providerName: 'Claude', available: true },
  ],
  ...patch,
});

const providers = [
  { id: 'anthropic', unavailable: null },
  { id: 'google', unavailable: "This provider's key is missing" },
];

describe('model of the AI actions', () => {
  it('[ui:ai-model-options] the options come grouped by provider, with "Server default" first and the unavailable ones marked with the reason', () => {
    const groups = aiModelChoiceGroups(slot(), providers);
    expect(groups.map((group) => group.providerName)).toEqual([null, 'Claude', 'Gemini']);
    expect(groups[0]?.choices).toEqual([{ key: 'default', label: 'Server default', available: true, ref: null }]);
    expect(groups[1]?.choices).toEqual([
      { key: 'anthropic/claude-haiku-5-5', label: 'Claude Haiku 5.5', available: true, ref: { providerId: 'anthropic', modelId: 'claude-haiku-5-5' } },
      { key: 'anthropic/claude-sonnet-5-5', label: 'Claude Sonnet 5.5', available: true, ref: { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' } },
    ]);
    expect(groups[2]?.choices).toEqual([
      {
        key: 'google/gemini-4-neon',
        label: "Gemini 4 Neon · This provider's key is missing",
        available: false,
        ref: { providerId: 'google', modelId: 'gemini-4-neon' },
      },
    ]);
  });

  it('[ui:ai-model-options] without a provider list, the unavailable option still says it cannot be used now; without options, only the default', () => {
    const groups = aiModelChoiceGroups(slot(), []);
    expect(groups[2]?.choices[0]?.label).toBe('Gemini 4 Neon · Unavailable now');
    expect(aiModelChoiceGroups(slot({ options: [] }), providers)).toHaveLength(1);
    expect(aiModelChoiceKey(null)).toBe('default');
    expect(aiModelChoiceKey({ providerId: 'anthropic', modelId: 'claude-haiku-5-5' })).toBe('anthropic/claude-haiku-5-5');
  });

  it('the origin phrase says whether the model was chosen here, is the server default, or does not exist', () => {
    const value = { providerId: 'anthropic', modelId: 'claude-haiku-5-5' };
    expect(aiModelSourceText(slot({ value, source: 'workspace' }))).toBe('In use: Claude Haiku 5.5, chosen by you.');
    expect(aiModelSourceText(slot({ value, source: 'environment' }))).toBe('In use: Claude Haiku 5.5, the server default.');
    expect(aiModelSourceText(slot({ value: { providerId: 'x', modelId: 'outside-the-catalog' }, source: 'environment' }))).toBe(
      'In use: outside-the-catalog, the server default.',
    );
    expect(aiModelSourceText(slot())).toContain('No model set');
  });

  it('[ui:default-model-text] with the catalog default, the phrase says "Default: Claude Haiku 5.5"; with no model at all, the text from before stays', () => {
    const value = { providerId: 'anthropic', modelId: 'claude-haiku-5-5' };
    expect(aiModelSourceText(slot({ value, source: 'default' }))).toBe('Default: Claude Haiku 5.5');
    expect(aiModelSourceText(slot({ value: null, source: null }))).toBe("No model set: without one, this AI actions option doesn't work.");
    expect(aiModelSelection(slot({ value, source: 'default' }))).toBeNull();
  });

  it('only the model chosen here counts as the choice of the person, and the comparison treats the default as a value', () => {
    const value = { providerId: 'anthropic', modelId: 'claude-haiku-5-5' };
    expect(aiModelSelection(slot({ value, source: 'workspace' }))).toEqual(value);
    expect(aiModelSelection(slot({ value, source: 'environment' }))).toBeNull();
    expect(sameAiModelRef(null, null)).toBe(true);
    expect(sameAiModelRef(value, null)).toBe(false);
    expect(sameAiModelRef(null, value)).toBe(false);
    expect(sameAiModelRef(value, { ...value })).toBe(true);
    expect(sameAiModelRef(value, { ...value, modelId: 'other' })).toBe(false);
    expect(sameAiModelRef(value, { ...value, providerId: 'other' })).toBe(false);
  });
});
