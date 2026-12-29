import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BRAIN_ABILITIES,
  AI_CREDENTIAL_PROVIDERS,
  AI_MODEL_SOURCES,
  AiCredentialInfo,
  AiCredentialOutput,
  AiCredentialWrite,
  AiProviderInfo,
  AiProviderUnavailable,
  ListAiProvidersOutput,
  REMOVE_AI_CREDENTIAL_OPERATION,
  SET_AI_APP_MODELS_OPERATION,
  SET_AI_CREDENTIAL_OPERATION,
  SetAiAppModelsInput,
  SetAiCredentialInput,
} from './index.ts';

const WHEN = '2026-11-21T12:00:00.000Z';
const BUDGET = { day: '2026-11-21', limitMicros: 5_000_000, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: WHEN };
const CONFIGURED = { kind: 'key', state: 'configured', source: 'workspace', setAt: WHEN } as const;

describe('AI configuration contracts', () => {
  it('[contracts:ai-config] the providers with a key, the operations and the new reason have the agreed values', () => {
    expect(AI_CREDENTIAL_PROVIDERS).toEqual(['anthropic', 'openai', 'google', 'ollama']);
    expect([SET_AI_CREDENTIAL_OPERATION, REMOVE_AI_CREDENTIAL_OPERATION, SET_AI_APP_MODELS_OPERATION]).toEqual(['set_ai_credential', 'remove_ai_credential', 'set_ai_app_models']);
    expect(AiProviderUnavailable.options).toEqual(['missing_key', 'missing_url', 'unreadable_key']);
  });

  it('[contracts:ai-config] the secret goes in only the registration body, 1 to 2048 characters, and no response has a place to carry it', () => {
    expect(SetAiCredentialInput.parse({ secret: 'x' })).toEqual({ secret: 'x' });
    expect(SetAiCredentialInput.safeParse({ secret: '' }).success).toBe(false);
    expect(SetAiCredentialInput.safeParse({ secret: 'x'.repeat(2049) }).success).toBe(false);
    expect(SetAiCredentialInput.safeParse({ secret: 'x', provider: 'openai' }).success).toBe(false);

    expect(AiCredentialInfo.parse(CONFIGURED)).toEqual(CONFIGURED);
    expect(AiCredentialInfo.safeParse({ ...CONFIGURED, secret: 'x' }).success).toBe(false);
    expect(AiCredentialInfo.safeParse({ ...CONFIGURED, state: 'ok' }).success).toBe(false);
    expect(AiCredentialOutput.safeParse({ provider: 'fake', credential: CONFIGURED }).success).toBe(false);
    expect(AiCredentialOutput.safeParse({ provider: 'ollama', credential: { ...CONFIGURED, kind: 'url' }, secret: 'x' }).success).toBe(false);
    expect(AiCredentialWrite.parse({ provider: 'google', setAt: null })).toEqual({ provider: 'google', setAt: null });
    expect(AiProviderInfo.safeParse({ id: 'openai', name: 'OpenAI', kind: 'cloud', unavailable: 'unreadable_key', credential: { ...CONFIGURED, state: 'unreadable' }, models: [], budget: BUDGET }).success).toBe(true);
    expect(AiProviderInfo.safeParse({ id: 'openai', name: 'OpenAI', kind: 'cloud', unavailable: null, models: [], budget: BUDGET }).success).toBe(false);
  });

  it('[contracts:ai-config] the model choice accepts null (the environment one) and trims the id, up to 100 characters', () => {
    expect(SetAiAppModelsInput.parse({ cloud: { provider: 'anthropic', model: ' claude-haiku-5-5 ' }, local: null })).toEqual({
      cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      local: null,
    });
    expect(SetAiAppModelsInput.safeParse({ cloud: null }).success).toBe(false);
    expect(SetAiAppModelsInput.safeParse({ cloud: { provider: 'other', model: 'm' }, local: null }).success).toBe(false);
    expect(SetAiAppModelsInput.safeParse({ cloud: { provider: 'openai', model: 'm'.repeat(101) }, local: null }).success).toBe(false);
    expect(SetAiAppModelsInput.safeParse({ cloud: { provider: 'openai', model: '   ' }, local: null }).success).toBe(false);
  });

  it('[contracts:ai-config] the provider list carries the mode, the secrets key and the models with their origin', () => {
    const list = {
      providers: [],
      mode: 'auto',
      secretsKey: 'configured',
      brainAbilities: DEFAULT_BRAIN_ABILITIES,
      appModels: { cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'workspace' }, local: { ref: null, source: null } },
    };
    expect(ListAiProvidersOutput.parse(list)).toEqual(list);
    expect(ListAiProvidersOutput.safeParse({ ...list, mode: 'real' }).success).toBe(false);
    expect(ListAiProvidersOutput.safeParse({ ...list, secretsKey: 'sim' }).success).toBe(false);
    expect(ListAiProvidersOutput.safeParse({ ...list, appModels: { ...list.appModels, local: { ref: null, source: 'database' } } }).success).toBe(false);
  });

  it('[ai:haiku-default] the `default` origin (the catalog default) applies to the model of the actions, never to the key', () => {
    expect(AI_MODEL_SOURCES).toEqual(['workspace', 'environment', 'default']);
    const list = {
      providers: [],
      mode: 'auto',
      secretsKey: 'configured',
      brainAbilities: DEFAULT_BRAIN_ABILITIES,
      appModels: { cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' }, local: { ref: null, source: null } },
    };
    expect(ListAiProvidersOutput.parse(list)).toEqual(list);
    expect(AiCredentialInfo.safeParse({ ...CONFIGURED, source: 'default' }).success).toBe(false);
  });
});
