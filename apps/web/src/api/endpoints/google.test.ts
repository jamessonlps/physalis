import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { queryKeys } from '../query-keys/index';
import { fetchAuthProviders, GOOGLE_START_PATH } from './google';

function recordingClient(status: number, body: unknown) {
  const calls: { url: string; method: string }[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      calls.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, method: init?.method ?? 'GET' });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    },
  });
  return { api, calls };
}

describe('[web-api:google-providers] the login providers through the API', () => {
  it('[web-api:google-providers] reads GET /auth/providers and validates it by the contract', async () => {
    const on = recordingClient(200, { google: true });
    expect(await fetchAuthProviders(on.api)).toEqual({ google: true });
    expect(await fetchAuthProviders(on.api, new AbortController().signal)).toEqual({ google: true });
    expect(on.calls).toEqual([
      { url: '/api/auth/providers', method: 'GET' },
      { url: '/api/auth/providers', method: 'GET' },
    ]);
    expect(await fetchAuthProviders(recordingClient(200, { google: false }).api)).toEqual({ google: false });
  });

  it('[web-api:google-providers] a response outside the contract is refused', async () => {
    await expect(fetchAuthProviders(recordingClient(200, { google: 'sim' }).api)).rejects.toThrow();
    await expect(fetchAuthProviders(recordingClient(200, {}).api)).rejects.toThrow();
  });

  it('[web-api:google-providers] the query key stays outside the workspace and the start is a navigation to the API', () => {
    expect(queryKeys.authProviders).toEqual(['auth-providers']);
    expect(GOOGLE_START_PATH).toBe('/api/auth/google/start');
  });
});
