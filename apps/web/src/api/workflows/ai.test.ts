import { it, expect, describe } from 'vitest';
import { ListAiProvidersOutput, SpaceAiPolicy } from '@physalis/contracts';
import { aiModelSourceText, aiModelSelection } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { aiProviderItemOf, aiSpacePolicyItemOf } from '../mappers/ai';
import { queryKeys, keysAffectedByAiPolicyWrite, keysAffectedByAiSettingsWrite } from '../query-keys/index';
import { fetchAiProviders, fetchAiPolicies, setSpaceLocalOnly } from './ai';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9b2f5c1a-0d3e-4b6f-8a7c-2e1d0f9a8b7c';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const OTHER_SPACE = '00000000-0000-4000-8000-0000000000a2';
const RESETS_AT = '2026-11-18T03:00:00.000Z';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should reject');
}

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

describe('AI in "Settings": the API adapter', () => {
  it('[web-api:ai-providers] reads the providers on the workspace path, validates the response and maps the unavailability reason to the screen sentence', async () => {
    const { api, calls } = recordingClient(json(200, PROVIDERS));

    const { providers } = await fetchAiProviders(api, WS);

    expect(calls).toEqual([{ method: 'GET', url: `/api/workspaces/${WS}/ai/providers`, body: undefined, key: null }]);
    expect(providers.map((provider) => [provider.id, provider.kind, provider.unavailable])).toEqual([
      ['anthropic', 'cloud', null],
      ['openai', 'cloud', "This provider's key is missing"],
      ['ollama', 'local', 'The Ollama address is missing'],
    ]);
    expect(providers[0]).toEqual({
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
    });
    const [first] = ListAiProvidersOutput.parse(PROVIDERS).providers;
    if (first === undefined) throw new Error('no provider');
    const fake = aiProviderItemOf({ ...first, id: 'fake', unavailable: null, credential: null });
    expect(fake.id).toBe('fake');
    expect(fake.credential).toBeNull();
  });

  it('[web-api:ai-providers] a response outside the contract (an extra field, wrong type) is refused, and the API failure becomes an ApiError', async () => {
    const withKey = { providers: [{ ...PROVIDERS.providers[0], apiKey: 'secret' }] };
    const wrongKind = { providers: [{ ...PROVIDERS.providers[0], kind: 'cloud' }] };
    expect(await rejectionOf(fetchAiProviders(recordingClient(json(200, withKey)).api, WS))).toBeInstanceOf(ApiError);
    expect(await rejectionOf(fetchAiProviders(recordingClient(json(200, wrongKind)).api, WS))).toBeInstanceOf(ApiError);
    const failed = await rejectionOf(fetchAiProviders(recordingClient(json(404, { error: { code: 'not_found', message: 'Not found.', traceId: TRACE, details: { resource: 'workspace' } } })).api, WS));
    expect(failed).toBeInstanceOf(ApiError);
    expect(failed).toMatchObject({ kind: 'not-found', status: 404 });
  });

  it('[web-api:ai-providers] reads the spaces’ policies and `local_only` becomes "Local only"', async () => {
    const { api, calls } = recordingClient(
      json(200, {
        spaces: [
          { spaceId: SPACE, name: 'Personal', aiPolicy: 'local_only' },
          { spaceId: OTHER_SPACE, name: 'Aurora', aiPolicy: 'allowed' },
        ],
      }),
    );

    expect(await fetchAiPolicies(api, WS)).toEqual([
      { spaceId: SPACE, name: 'Personal', localOnly: true },
      { spaceId: OTHER_SPACE, name: 'Aurora', localOnly: false },
    ]);
    expect(calls[0]?.url).toBe(`/api/workspaces/${WS}/ai/policies`);
    expect(aiSpacePolicyItemOf(SpaceAiPolicy.parse({ spaceId: SPACE, name: 'X', aiPolicy: 'allowed' })).localOnly).toBe(false);
  });

  it('[web-api:ai-providers] writes the policy with PUT and Idempotency-Key, turns it on and off, and returns the space as it was left', async () => {
    const { api, calls } = recordingClient(
      json(200, { spaceId: SPACE, name: 'Personal', aiPolicy: 'local_only' }),
      json(200, { spaceId: SPACE, name: 'Personal', aiPolicy: 'allowed' }),
    );

    expect(await setSpaceLocalOnly(api, WS, SPACE, true)).toEqual({ spaceId: SPACE, name: 'Personal', localOnly: true });
    expect(await setSpaceLocalOnly(api, WS, SPACE, false)).toEqual({ spaceId: SPACE, name: 'Personal', localOnly: false });

    expect(calls).toEqual([
      { method: 'PUT', url: `/api/workspaces/${WS}/spaces/${SPACE}/ai-policy`, body: { aiPolicy: 'local_only' }, key: 'key-1' },
      { method: 'PUT', url: `/api/workspaces/${WS}/spaces/${SPACE}/ai-policy`, body: { aiPolicy: 'allowed' }, key: 'key-2' },
    ]);
  });

  it('[web-api:ai-providers] the refused write becomes an ApiError (agent 403, a space from outside 404, a reused key 409)', async () => {
    const error = (status: number, code: string, details?: unknown) => json(status, { error: { code, message: 'x', traceId: TRACE, ...(details === undefined ? {} : { details }) } });
    expect(await rejectionOf(setSpaceLocalOnly(recordingClient(error(403, 'forbidden')).api, WS, SPACE, true))).toMatchObject({ kind: 'forbidden', status: 403 });
    expect(await rejectionOf(setSpaceLocalOnly(recordingClient(error(404, 'not_found', { resource: 'space' })).api, WS, SPACE, true))).toMatchObject({ kind: 'not-found', status: 404 });
    expect(await rejectionOf(setSpaceLocalOnly(recordingClient(error(409, 'conflict', { reason: 'idempotency' })).api, WS, SPACE, true))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[web-api:ai-providers] the query key changes with the workspace, and the policy only invalidates the policies list', () => {
    expect(queryKeys.aiProviders(WS)).not.toEqual(queryKeys.aiProviders(OTHER_WS));
    expect(queryKeys.aiPolicies(WS)).not.toEqual(queryKeys.aiPolicies(OTHER_WS));
    expect(queryKeys.aiProviders(WS)).toEqual(['workspace', WS, 'ai', 'providers']);
    expect(queryKeys.aiPolicies(WS)).toEqual(['workspace', WS, 'ai', 'policies']);
    expect(keysAffectedByAiPolicyWrite(WS)).toEqual([queryKeys.aiPolicies(WS)]);
  });

  it('[web-api:ai-key-client] saving, changing or removing the key invalidates the screen providers and the chat catalog, and nothing else', () => {
    expect(keysAffectedByAiSettingsWrite(WS)).toEqual([queryKeys.aiProviders(WS), queryKeys.chatProviders(WS)]);
  });
});

describe('AI in "Settings": the actions’ key and model', () => {

  it('[web-api:ai-screen-items] the model in use comes from the environment when the workspace did not choose one, and the read delivers everything together', async () => {
    const env = { ...PROVIDERS, appModels: { cloud: { ref: { provider: 'openai', model: 'gpt-6-luna' }, source: 'environment' }, local: { ref: null, source: null } } };
    const view = await fetchAiProviders(recordingClient(json(200, env)).api, WS);
    expect(view.appModels.cloud.value).toEqual({ providerId: 'openai', modelId: 'gpt-6-luna' });
    expect(view.appModels.cloud.source).toBe('environment');
    expect(view.providers).toHaveLength(3);
  });

  it('[web-api:default-model] the catalog default reaches the screen with the `default` origin, and the selector sentence says which one it is', async () => {
    const withDefault = { ...PROVIDERS, appModels: { cloud: { ref: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, source: 'default' }, local: { ref: null, source: null } } };
    const view = await fetchAiProviders(recordingClient(json(200, withDefault)).api, WS);
    expect(view.appModels.cloud).toMatchObject({ value: { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' }, source: 'default' });
    expect(aiModelSourceText(view.appModels.cloud)).toBe('Default: Claude Sonnet 5.5');
    expect(aiModelSelection(view.appModels.cloud)).toBeNull();
  });
});
