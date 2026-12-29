import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { login, fetchMe, logout, checkHealth } from './session';

const USER_ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const FIRST = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SECOND = '9b2f5c1a-0d3e-4b6f-8a7c-2e1d0f9a8b7c';
const ACTOR_ID = '3d1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b';
const ME = {
  user: { id: USER_ID, email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' },
  workspaces: [
    { id: FIRST, name: 'Personal', role: 'owner', actor: { id: ACTOR_ID, name: 'John Doe' } },
    { id: SECOND, name: 'Work', role: 'owner', actor: null },
  ],
};

function recordingClient(reply: () => Response) {
  const calls: { url: string; method: string; body: unknown; signal: AbortSignal | null | undefined }[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        signal: init?.signal,
      });
      return Promise.resolve(reply());
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });

describe('user session', () => {
  it('sign in sends the email and the password in the password field to POST /auth/login and returns /me', async () => {
    const { api, calls } = recordingClient(json(200, ME));

    const me = await login(api, { email: 'dev@physalis.local', password: 'test-secret' });

    expect(calls).toEqual([{ url: '/api/auth/login', method: 'POST', body: { email: 'dev@physalis.local', password: 'test-secret' }, signal: undefined }]);
    expect(me.user.email).toBe('dev@physalis.local');
  });

  it('the person signing in comes from GET /me, with the query cancellation signal', async () => {
    const { api, calls } = recordingClient(json(200, ME));
    const controller = new AbortController();

    await fetchMe(api, controller.signal);
    await fetchMe(api);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', '/api/me'],
      ['GET', '/api/me'],
    ]);
    expect(calls[0]?.signal).toBe(controller.signal);
    expect(calls[1]?.signal).toBeUndefined();
  });

  it('sign out calls POST /auth/logout and accepts the 204 with no body', async () => {
    const { api, calls } = recordingClient(() => new Response(null, { status: 204 }));

    await expect(logout(api)).resolves.toBeUndefined();
    expect(calls.map((call) => [call.method, call.url])).toEqual([['POST', '/api/auth/logout']]);
  });

  it('the API is up when GET /health answers ok; an error or a response outside the contract means down', async () => {
    expect(await checkHealth(recordingClient(json(200, { status: 'ok' })).api)).toBe(true);
    expect(await checkHealth(recordingClient(json(500, {})).api)).toBe(false);
    expect(await checkHealth(recordingClient(json(200, { status: 'maybe' })).api)).toBe(false);
  });
});
