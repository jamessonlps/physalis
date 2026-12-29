import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { setAiCredential, removeAiCredential, setAiAppModels } from './ai';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const RESETS_AT = '2026-11-18T03:00:00.000Z';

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

describe('AI in "Settings": the key and the actions model', () => {
  const SECRET = 'sk-ant-random-key-9f3a1c7e5b2d';
  const credentialReply = (provider: string, credential: unknown) => json(200, { provider, credential });

  it('[web-api:ai-key-client] registers with PUT and Idempotency-Key, the body only with the secret, and the response carries only the key state', async () => {
    const { api, calls } = recordingClient(credentialReply('anthropic', { kind: 'key', state: 'configured', source: 'workspace', setAt: RESETS_AT }));

    const output = await setAiCredential(api, WS, 'anthropic', SECRET);

    expect(calls).toEqual([{ method: 'PUT', url: `/api/workspaces/${WS}/ai/providers/anthropic/credential`, body: { secret: SECRET }, key: 'key-1' }]);
    expect(output).toEqual({ provider: 'anthropic', credential: { kind: 'key', state: 'configured', source: 'workspace', setAt: RESETS_AT } });
    expect(JSON.stringify(output)).not.toContain(SECRET);
  });

  it('[web-api:ai-key-client] removes with DELETE and Idempotency-Key, no body, and a provider that takes no key is refused before calling the API', async () => {
    const { api, calls } = recordingClient(credentialReply('ollama', { kind: 'url', state: 'missing', source: null, setAt: null }));

    expect(await removeAiCredential(api, WS, 'ollama')).toEqual({ provider: 'ollama', credential: { kind: 'url', state: 'missing', source: null, setAt: null } });
    expect(calls).toEqual([{ method: 'DELETE', url: `/api/workspaces/${WS}/ai/providers/ollama/credential`, body: undefined, key: 'key-1' }]);

    const untouched = recordingClient();
    await expect(setAiCredential(untouched.api, WS, 'fake', SECRET)).rejects.toThrow();
    await expect(removeAiCredential(untouched.api, WS, 'fake')).rejects.toThrow();
    expect(untouched.calls).toEqual([]);
  });

  it('[web-api:ai-models-client] saves the models with PUT and Idempotency-Key, and "Server default" goes as null', async () => {
    const slots = { cloud: { ref: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, source: 'workspace' }, local: { ref: null, source: null } };
    const { api, calls } = recordingClient(json(200, slots), json(200, { cloud: { ref: null, source: null }, local: { ref: null, source: null } }));

    expect(await setAiAppModels(api, WS, { cloud: { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' }, local: null })).toEqual(slots);
    await setAiAppModels(api, WS, { cloud: null, local: null });

    expect(calls).toEqual([
      { method: 'PUT', url: `/api/workspaces/${WS}/ai/app-models`, body: { cloud: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, local: null }, key: 'key-1' },
      { method: 'PUT', url: `/api/workspaces/${WS}/ai/app-models`, body: { cloud: null, local: null }, key: 'key-2' },
    ]);
  });

  it('[web-api:ai-models-client] a provider the API does not know does not become "Server default": it is refused before calling', async () => {
    const { api, calls } = recordingClient();
    await expect(setAiAppModels(api, WS, { cloud: { providerId: 'cloud-x', modelId: 'm' }, local: null })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
