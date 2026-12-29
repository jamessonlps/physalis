import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAIN_ABILITIES, type AiStoredCredential, type AiWorkspaceConfig, type RevealableSecret } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { readAiEnv } from './env.ts';
import { appModelAvailable, appModelSlots, credentialInfo, defaultCloudModel, describeAiSettings, effectiveAiEnv } from './settings.ts';

const SET_AT = '2026-11-21T12:00:00.000Z';
const envKey = `env-${randomUUID()}`;
const workspaceKey = `ws-${randomUUID()}`;

function secret(value: string): RevealableSecret {
  return { reveal: () => value, toJSON: () => '[secret]' };
}

function config(overrides: Partial<AiWorkspaceConfig> = {}): AiWorkspaceConfig {
  return { workspaceId: randomUUID(), revision: 1, secretsKey: 'configured', brainAbilities: DEFAULT_BRAIN_ABILITIES, credentials: {}, appModels: { cloud: null, local: null }, ...overrides };
}

const ok = (value: string): AiStoredCredential => ({ state: 'ok', secret: secret(value), setAt: SET_AT });
const unreadable: AiStoredCredential = { state: 'unreadable', setAt: SET_AT };

const auto = readAiEnv({ ANTHROPIC_API_KEY: envKey, OPENAI_API_KEY: envKey, OLLAMA_BASE_URL: 'http://127.0.0.1:11434', AI_APP_MODEL: 'anthropic/claude-sonnet-5-5' });
const fake = readAiEnv({ AI_PROVIDER: 'fake' });

describe('AI configuration over the environment', () => {
  it('[ai:workspace-runtime] the workspace key wins over the environment one; without it the environment one applies; an unreadable one does not fall back to the environment', () => {
    const effective = effectiveAiEnv(auto, config({ credentials: { anthropic: ok(workspaceKey), openai: unreadable, google: ok(workspaceKey) } }));

    expect(effective.env.anthropicApiKey).toBe(workspaceKey);
    expect(effective.env.openaiApiKey).toBeUndefined();
    expect(effective.env.googleApiKey).toBe(workspaceKey);
    expect(effective.env.ollamaBaseUrl).toBe('http://127.0.0.1:11434');
    expect(effective.unreadable).toEqual(['openai']);
    expect(effective.env.limitMicros).toBe(auto.limitMicros);
    expect(effectiveAiEnv(auto, config()).env.anthropicApiKey).toBe(envKey);
  });

  it('[ai:workspace-runtime] the workspace model wins over the environment one; what does not count in the catalog or in the mode is ignored', () => {
    const chosen = effectiveAiEnv(auto, config({ appModels: { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: { provider: 'ollama', model: 'gemma4' } } }));
    expect(chosen.env.app).toEqual({ cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: { provider: 'ollama', model: 'gemma4' } });

    const invalid = effectiveAiEnv(auto, config({ appModels: { cloud: { provider: 'fake', model: 'fake-chat' }, local: { provider: 'anthropic', model: 'claude-haiku-5-5' } } }));
    expect(invalid.env.app).toEqual(auto.app);
  });

  it('[ai:workspace-runtime] with `fake`, the stored keys go unused and only the fake models count', () => {
    const effective = effectiveAiEnv(fake, config({ credentials: { anthropic: ok(workspaceKey), openai: unreadable }, appModels: { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null } }));

    expect(effective.unreadable).toEqual([]);
    expect(effective.env.anthropicApiKey).toBeUndefined();
    expect(effective.env.app).toEqual(fake.app);
    expect(appModelAvailable(fake, 'cloud', { provider: 'fake', model: 'fake-chat' })).toBe(true);
    expect(appModelAvailable(fake, 'cloud', { provider: 'anthropic', model: 'claude-haiku-5-5' })).toBe(false);
  });

  it('[ai:workspace-runtime] the model rule: from the catalog, chat, the provider type and the mode', () => {
    expect(appModelAvailable(auto, 'cloud', { provider: 'anthropic', model: 'claude-haiku-5-5' })).toBe(true);
    expect(appModelAvailable(auto, 'local', { provider: 'anthropic', model: 'claude-haiku-5-5' })).toBe(false);
    expect(appModelAvailable(auto, 'cloud', { provider: 'anthropic', model: 'does-not-exist' })).toBe(false);
    expect(appModelAvailable(auto, 'cloud', { provider: 'openai', model: 'text-embedding-3-small' })).toBe(false);
    expect(appModelAvailable(auto, 'cloud', { provider: 'fake', model: 'fake-chat' })).toBe(false);
  });

  it('[ai:workspace-runtime] the sources: from the workspace (with the date), from the environment, unreadable or missing; and the models with their source', () => {
    const described = describeAiSettings(auto, config({ secretsKey: 'missing', credentials: { anthropic: ok(workspaceKey), google: unreadable }, appModels: { cloud: null, local: null } }));

    expect(described).toEqual({
      mode: 'auto',
      secretsKey: 'missing',
      credentials: {
        anthropic: { kind: 'key', state: 'configured', source: 'workspace', setAt: SET_AT },
        openai: { kind: 'key', state: 'configured', source: 'environment', setAt: null },
        google: { kind: 'key', state: 'unreadable', source: 'workspace', setAt: SET_AT },
        ollama: { kind: 'url', state: 'configured', source: 'environment', setAt: null },
      },
      appModels: { cloud: { ref: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, source: 'environment' }, local: { ref: null, source: null } },
    });
    expect(JSON.stringify(described)).not.toContain(workspaceKey);
    expect(JSON.stringify(described)).not.toContain(envKey);
    expect(credentialInfo(readAiEnv({}), 'ollama', undefined)).toEqual({ kind: 'url', state: 'missing', source: null, setAt: null });
    expect(appModelSlots(auto, config({ appModels: { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null } }))).toEqual({
      cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'workspace' },
      local: { ref: null, source: null },
    });
  });
});

describe('the catalog default', () => {
  const HAIKU = { provider: 'anthropic', model: 'claude-haiku-5-5' } as const;
  const keys = readAiEnv({ ANTHROPIC_API_KEY: envKey, OPENAI_API_KEY: envKey });

  it('[ai:haiku-default] with the Claude key and nothing chosen, the cloud model of the actions is Haiku with the source `default`; the local one has no default', () => {
    expect(appModelSlots(readAiEnv({ ANTHROPIC_API_KEY: envKey }), config())).toEqual({ cloud: { ref: HAIKU, source: 'default' }, local: { ref: null, source: null } });
    expect(describeAiSettings(readAiEnv({}), config({ credentials: { anthropic: ok(workspaceKey) } })).appModels.cloud).toEqual({ ref: HAIKU, source: 'default' });
    expect(appModelSlots(readAiEnv({ ANTHROPIC_API_KEY: envKey, OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }), config()).local).toEqual({ ref: null, source: null });
  });

  it('[ai:haiku-default] the workspace choice and the environment win over the default', () => {
    const chosen = config({ appModels: { cloud: { provider: 'openai', model: 'gpt-6.2-astra' }, local: null } });
    expect(appModelSlots(keys, chosen).cloud).toEqual({ ref: { provider: 'openai', model: 'gpt-6.2-astra' }, source: 'workspace' });
    const fromEnv = readAiEnv({ ANTHROPIC_API_KEY: envKey, AI_APP_MODEL: 'openai/gpt-6.2-sol' });
    expect(appModelSlots(fromEnv, config()).cloud).toEqual({ ref: { provider: 'openai', model: 'gpt-6.2-sol' }, source: 'environment' });
    const local = { provider: 'ollama', model: 'gemma4' } as const;
    const withOllama = readAiEnv({ ANTHROPIC_API_KEY: envKey, OLLAMA_BASE_URL: 'http://127.0.0.1:11434' });
    expect(appModelSlots(withOllama, config({ appModels: { cloud: null, local } }))).toEqual({ cloud: { ref: null, source: null }, local: { ref: local, source: 'workspace' } });
    const localFromEnv = readAiEnv({ ANTHROPIC_API_KEY: envKey, OLLAMA_BASE_URL: 'http://127.0.0.1:11434', AI_APP_LOCAL_MODEL: 'ollama/gemma4' });
    expect(appModelSlots(localFromEnv, config()).cloud).toEqual({ ref: null, source: null });
  });

  it('[ai:haiku-default] with no cloud provider available it is null; the default follows the catalog order among the available ones', () => {
    expect(appModelSlots(readAiEnv({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }), config()).cloud).toEqual({ ref: null, source: null });
    expect(appModelSlots(keys, config({ credentials: { anthropic: unreadable } })).cloud).toEqual({ ref: { provider: 'openai', model: 'gpt-6.2-sol' }, source: 'default' });
    expect(appModelSlots(readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: envKey }), config()).cloud.ref).toEqual({ provider: 'google', model: 'gemini-4-hydrogen' });
    expect(defaultCloudModel('auto', () => false)).toBeNull();
    expect(defaultCloudModel('auto', (provider) => provider === 'fake')).toBeNull();
    expect(defaultCloudModel('fake', () => true)).toEqual({ provider: 'fake', model: 'fake-chat' });
    expect(appModelSlots({ ...fake, app: { cloud: null, local: null } }, config()).cloud).toEqual({ ref: { provider: 'fake', model: 'fake-chat' }, source: 'default' });
  });

  it('[ai:model-outside-catalog] a stored choice that is retired or blocked falls back to the default, without an error', () => {
    for (const model of ['gpt-6.1-sol', 'gpt-6-astra']) {
      const stored = config({ appModels: { cloud: { provider: 'openai', model }, local: null } });
      expect(appModelSlots(keys, stored).cloud).toEqual({ ref: HAIKU, source: 'default' });
      expect(effectiveAiEnv(keys, stored).env.app.cloud).toBeNull();
    }
    const opus = config({ appModels: { cloud: { provider: 'anthropic', model: 'claude-opus-5-5' }, local: null } });
    expect(appModelSlots(keys, opus).cloud).toEqual({ ref: HAIKU, source: 'default' });
    expect(appModelAvailable(keys, 'cloud', { provider: 'anthropic', model: 'claude-opus-5-5' })).toBe(false);
    expect(appModelAvailable(keys, 'cloud', { provider: 'openai', model: 'gpt-6.1-sol' })).toBe(false);
  });
});
