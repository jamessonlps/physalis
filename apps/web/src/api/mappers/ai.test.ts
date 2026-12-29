import { it, expect, describe } from 'vitest';
import { ListAiProvidersOutput } from '@physalis/contracts';

import { aiProvidersViewOf } from './ai';

const RESETS_AT = '2026-11-18T03:00:00.000Z';

const BUDGET = { day: '2026-11-17', limitMicros: 5_000_000, spentMicros: 420_000, reservedMicros: 0, calls: 12, inFlight: 0, maxInFlight: 3, resetsAt: RESETS_AT };
const PROVIDERS = {
  providers: [
    {
      id: 'anthropic',
      name: 'Claude',
      kind: 'cloud',
      unavailable: null,
      credential: { kind: 'key', state: 'configured', source: 'workspace', setAt: RESETS_AT },
      models: [
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: 'Balanced', purpose: 'chat' },
        { id: 'embed-a', name: 'Vectors A', description: 'Vectors', purpose: 'embedding' },
      ],
      budget: BUDGET,
    },
    {
      id: 'openai',
      name: 'OpenAI',
      kind: 'cloud',
      unavailable: 'missing_key',
      credential: { kind: 'key', state: 'missing', source: null, setAt: null },
      models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', description: 'Fast', purpose: 'chat' }],
      budget: { ...BUDGET, spentMicros: 0, calls: 0 },
    },
    {
      id: 'ollama',
      name: 'Ollama',
      kind: 'local',
      unavailable: 'missing_url',
      credential: { kind: 'url', state: 'missing', source: null, setAt: null },
      models: [
        { id: 'llama3.1', name: 'Llama 3.1', description: 'Local', purpose: 'chat' },
        { id: 'nomic', name: 'Nomic', description: 'Vectors', purpose: 'embedding' },
      ],
      budget: { ...BUDGET, spentMicros: 0, calls: 0 },
    },
  ],
  mode: 'auto',
  secretsKey: 'configured',
  appModels: { cloud: { ref: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, source: 'workspace' }, local: { ref: null, source: null } },
  brainAbilities: { editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true },
};

describe('AI in "Settings": the key and the actions model', () => {

  it('[web-api:ai-screen-items] builds the key of each provider, the options of each use (only chat, only of the type, unavailable ones marked) and the notice about the secrets key', () => {
    const view = aiProvidersViewOf(ListAiProvidersOutput.parse({ ...PROVIDERS, secretsKey: 'missing', mode: 'fake' }));

    expect(view.mode).toBe('fake');
    expect(view.secretsKeyMissing).toBe(true);
    expect(view.providers.map((provider) => provider.credential)).toEqual([
      { kind: 'key', state: 'configured', source: 'workspace', setAt: RESETS_AT },
      { kind: 'key', state: 'missing', source: null, setAt: null },
      { kind: 'url', state: 'missing', source: null, setAt: null },
    ]);
    expect(view.appModels.cloud).toEqual({
      value: { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' },
      source: 'workspace',
      options: [
        { providerId: 'anthropic', modelId: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', providerName: 'Claude', available: true },
        { providerId: 'openai', modelId: 'gpt-6-luna', label: 'GPT-6 Luna', providerName: 'OpenAI', available: false },
      ],
    });
    expect(view.appModels.local).toEqual({
      value: null,
      source: null,
      options: [{ providerId: 'ollama', modelId: 'llama3.1', label: 'Llama 3.1', providerName: 'Ollama', available: false }],
    });

    const ready = aiProvidersViewOf(ListAiProvidersOutput.parse({ ...PROVIDERS, mode: 'auto', secretsKey: 'configured' }));
    expect(ready.secretsKeyMissing).toBe(false);
    expect(ready.mode).toBe('auto');
  });
});
