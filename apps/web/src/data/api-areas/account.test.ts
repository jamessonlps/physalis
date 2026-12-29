import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';

import { clockOf, clockTimeZone, resetClockTimeZone } from '../../api/core/clock';
import { createApiClient } from '../../api/core/client';
import { queryKeys } from '../../api/query-keys/index';
import { changeOwnPassword, completeFirstAccess, saveOwnProfile } from './account';

const USER_ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const WORKSPACE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ACTOR = '3d1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const ME = {
  user: { id: USER_ID, email: 'ana@example.com', timezone: 'Asia/Tokyo', locale: 'pt-BR' },
  workspaces: [{ id: WORKSPACE, name: 'Home', role: 'owner', actor: { id: ACTOR, name: 'Ana Lima' } }],
};
const REQUEST = { name: 'Ana Lima', email: 'ana@example.com', password: 'long-test-password', workspace: 'Home', timeZone: 'Asia/Tokyo' };

function server(status: number, body: unknown) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const client = createApiClient({
    createKey: () => 'key',
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      calls.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    },
  });
  return { client, calls };
}

afterEach(() => {
  resetClockTimeZone();
});

describe('[web:first-access-container] the first-access and account container in API mode', () => {
  it('[web:first-access-container] creates the account through POST /auth/first-access, signs in with the new /me, closes the first access and puts the timezone in the clock', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['workspace', 'from-another-person', 'hierarchy'], { oldOne: true });
    const { client, calls } = server(201, ME);

    const result = await completeFirstAccess(queryClient, client, REQUEST);

    expect(result).toEqual({ kind: 'ok' });
    expect(calls).toEqual([
      {
        url: '/api/auth/first-access',
        method: 'POST',
        body: { name: 'Ana Lima', email: 'ana@example.com', password: 'long-test-password', workspaceName: 'Home', timezone: 'Asia/Tokyo', locale: 'en' },
      },
    ]);
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(ME);
    expect(queryClient.getQueryData(queryKeys.firstAccess)).toBe(false);
    expect(queryClient.getQueryData(['workspace', 'from-another-person', 'hierarchy'])).toBeUndefined();
    expect(clockTimeZone()).toBe('Asia/Tokyo');
    expect(clockOf(new Date('2026-11-12T16:00:00.000Z')).today).toBe('2026-11-13');
  });

  it('[web:first-access-container] closed (404) comes back as already done, without touching the cache', async () => {
    const queryClient = new QueryClient();
    const { client } = server(404, { error: { code: 'not_found', message: 'First-time setup already done.', traceId: TRACE } });

    expect(await completeFirstAccess(queryClient, client, REQUEST)).toEqual({ kind: 'already-done' });
    expect(queryClient.getQueryData(queryKeys.me)).toBeUndefined();
  });

  it('[web:first-access-container] saving the profile writes the /me to the cache and the timezone to the clock; a refusal comes back with the field', async () => {
    const queryClient = new QueryClient();
    const saved = server(200, ME);

    expect(await saveOwnProfile(queryClient, saved.client, { name: 'Ana Lima', email: 'ana@example.com', timeZone: 'Asia/Tokyo', locale: 'pt-BR' }, 'ana@example.com')).toEqual({ ok: true });
    expect(saved.calls[0]?.body).toEqual({ name: 'Ana Lima', timezone: 'Asia/Tokyo', locale: 'pt-BR' });
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(ME);
    expect(clockTimeZone()).toBe('Asia/Tokyo');

    const refused = server(422, { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['email'], code: 'email_taken' }] } } });
    expect(await saveOwnProfile(queryClient, refused.client, { name: 'Ana', email: 'another@example.com', timeZone: 'UTC', locale: 'pt-BR', currentPassword: 'a' }, 'ana@example.com')).toEqual({
      ok: false,
      field: 'email',
      message: 'An account with this email already exists.',
    });
  });

  it('[web:first-access-container] changing the password invalidates everything that belongs to the workspace; a wrong password invalidates nothing', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(queryKeys.connections(WORKSPACE), []);
    const ok = server(200, { revoked: { sessions: 1, mcpTokens: 2, agentSessions: 0 } });

    expect(await changeOwnPassword(queryClient, ok.client, WORKSPACE, 'current', 'new-long-password')).toBe('ok');
    expect(queryClient.getQueryState(queryKeys.connections(WORKSPACE))?.isInvalidated).toBe(true);

    const other = new QueryClient();
    other.setQueryData(queryKeys.connections(WORKSPACE), []);
    const wrong = server(422, { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }] } } });
    expect(await changeOwnPassword(other, wrong.client, WORKSPACE, 'wrong', 'new-long-password')).toBe('wrong-password');
    expect(other.getQueryState(queryKeys.connections(WORKSPACE))?.isInvalidated).toBe(false);
    expect(await changeOwnPassword(other, ok.client, null, 'current', 'new-long-password')).toBe('ok');
  });
});
