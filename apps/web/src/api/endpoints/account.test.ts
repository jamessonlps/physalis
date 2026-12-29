import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError, isApiError } from '../core/errors';
import { changePassword, updateProfile, profileBody, firstAccess, fetchFirstAccessOpen } from './account';

const USER_ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const WORKSPACE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ACTOR = '3d1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b';
const ME = {
  user: { id: USER_ID, email: 'new@example.com', timezone: 'Europe/Lisbon', locale: 'pt-BR' },
  workspaces: [{ id: WORKSPACE, name: 'Personal', role: 'owner', actor: { id: ACTOR, name: 'Ana Lima' } }],
};

function recordingClient(reply: () => Response) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      calls.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(reply());
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

async function errorFrom(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run();
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('should fail');
}

describe('[web-api:account] the account through the API', () => {
  it('[web-api:account] changing the password sends both passwords to POST /auth/password and validates the counts', async () => {
    const { api, calls } = recordingClient(json(200, { revoked: { sessions: 2, mcpTokens: 1, agentSessions: 0 } }));

    const result = await changePassword(api, { currentPassword: 'current-test-password', newPassword: 'new-test-password' });

    expect(calls).toEqual([{ url: '/api/auth/password', method: 'POST', body: { currentPassword: 'current-test-password', newPassword: 'new-test-password' } }]);
    expect(result).toEqual({ revoked: { sessions: 2, mcpTokens: 1, agentSessions: 0 } });
  });

  it('[web-api:account] a response outside the contract is refused', async () => {
    const { api } = recordingClient(json(200, { revoked: { sessions: -1 } }));

    expect((await errorFrom(() => changePassword(api, { currentPassword: 'a', newPassword: 'b'.repeat(12) }))).kind).toBe('invalid-response');
  });

  it('[web-api:account] saving the profile sends name and time zone; the email and the current password only when the email is different', async () => {
    const { api, calls } = recordingClient(json(200, ME));

    const me = await updateProfile(api, { name: 'Ana Lima', email: 'new@example.com', timeZone: 'Europe/Lisbon', locale: 'en', currentPassword: 'current-test-password' }, 'old@example.com');

    expect(calls).toEqual([
      { url: '/api/me', method: 'PATCH', body: { name: 'Ana Lima', timezone: 'Europe/Lisbon', locale: 'en', email: 'new@example.com', currentPassword: 'current-test-password' } },
    ]);
    expect(me.user.timezone).toBe('Europe/Lisbon');
    expect(profileBody({ name: 'Ana', email: ' Old@Example.com ', timeZone: 'UTC', locale: 'pt-BR', currentPassword: 'x' }, 'old@example.com')).toEqual({ name: 'Ana', timezone: 'UTC', locale: 'pt-BR' });
    expect(profileBody({ name: 'Ana', email: 'new@example.com', timeZone: 'UTC', locale: 'pt-BR' }, 'old@example.com')).toEqual({ name: 'Ana', timezone: 'UTC', locale: 'pt-BR', email: 'new@example.com' });
  });

  it('[web-api:account] first access maps the screen names, and the GET says whether it is still open', async () => {
    const { api, calls } = recordingClient(json(201, ME));
    await firstAccess(api, { name: 'Ana Lima', email: 'ana@example.com', password: 'long-test-password', workspace: 'Home', timeZone: 'Europe/Lisbon' }, 'pt-BR');
    expect(calls).toEqual([
      {
        url: '/api/auth/first-access',
        method: 'POST',
        body: { name: 'Ana Lima', email: 'ana@example.com', password: 'long-test-password', workspaceName: 'Home', timezone: 'Europe/Lisbon', locale: 'pt-BR' },
      },
    ]);

    const open = recordingClient(json(200, { open: true }));
    expect(await fetchFirstAccessOpen(open.api)).toBe(true);
    expect(await fetchFirstAccessOpen(open.api, new AbortController().signal)).toBe(true);
    expect(open.calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', '/api/auth/first-access'],
      ['GET', '/api/auth/first-access'],
    ]);
    expect(await fetchFirstAccessOpen(recordingClient(json(200, { open: false })).api)).toBe(false);
  });
});
