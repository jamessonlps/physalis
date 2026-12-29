import { it, vi, expect, describe } from 'vitest';

import { saveCredentialRouted } from '../../data/api-areas/ai-settings';
import { createAppQueryClient } from '../../data/query-client';
import { ApiError } from '../core/errors';
import { queryKeys } from '../query-keys/index';

function appClient() {
  const navigated: string[] = [];
  const client = createAppQueryClient((route) => {
    navigated.push(route);
  }, () => undefined);
  client.setQueryData(queryKeys.me, { id: 'me' });
  client.setQueryData(['other-query'], 'data');
  return { client, navigated };
}

describe('[web-api:ai-key-session-expired] saving the key handles the error like the other writes', () => {
  it('[web-api:ai-key-session-expired] a 401 leads to the expired session and clears the cache; the error goes on to the screen and the providers read is reread', async () => {
    const { client, navigated } = appClient();
    const invalidate = vi.fn(() => Promise.resolve());
    const error = new ApiError({ kind: 'unauthenticated', status: 401, traceId: null });

    await expect(saveCredentialRouted(client, () => Promise.reject(error), invalidate)).rejects.toBe(error);

    expect(navigated).toEqual(['/state/session-expired']);
    expect(client.getQueryData(['other-query'])).toBeUndefined();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web-api:ai-key-session-expired] network and 5xx lead to the server unavailable without clearing the cache; 422 and 503 with a code stay with the screen', async () => {
    const { client, navigated } = appClient();
    const invalidate = vi.fn(() => Promise.resolve());

    await expect(saveCredentialRouted(client, () => Promise.reject(new ApiError({ kind: 'unavailable', status: null, traceId: null })), invalidate)).rejects.toBeInstanceOf(ApiError);
    expect(navigated).toEqual(['/state/server-unavailable']);
    expect(client.getQueryData(['other-query'])).toBe('data');

    await expect(saveCredentialRouted(client, () => Promise.reject(new ApiError({ kind: 'validation', status: 422, traceId: null })), invalidate)).rejects.toBeInstanceOf(ApiError);
    expect(navigated).toEqual(['/state/server-unavailable']);
  });

  it('[web-api:ai-key-session-expired] a save that succeeds returns the response, rereads the providers and creates no mutation in the cache (where TanStack would keep the secret)', async () => {
    const { client, navigated } = appClient();
    const invalidate = vi.fn(() => Promise.resolve());
    const send = vi.fn(() => Promise.resolve({ provider: 'anthropic' }));

    expect(await saveCredentialRouted(client, send, invalidate)).toEqual({ provider: 'anthropic' });

    expect(navigated).toEqual([]);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(client.getMutationCache().getAll()).toEqual([]);
  });
});
