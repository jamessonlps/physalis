import { it, expect, describe } from 'vitest';
import { MeResponse } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchMe } from '../endpoints/session';
import { selfActorIdOf } from './actors';
import { activeWorkspaceOf, currentUserOf } from './session';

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

  it('the active workspace is the first one in /me; without a workspace, none', () => {
    expect(activeWorkspaceOf(MeResponse.parse({ ...ME, workspaces: [] }))).toBeNull();
  });

  it('the app user is your actor in the active workspace, with their name and the "You" mark', async () => {
    const { api } = recordingClient(json(200, ME));
    const me = await fetchMe(api);

    expect(activeWorkspaceOf(me)?.id).toBe(FIRST);
    expect(currentUserOf(me)).toEqual({ id: ACTOR_ID, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(selfActorIdOf(me)).toBe(ACTOR_ID);
  });

  it('without the actor in the active workspace, the app user appears by email, with the user id', () => {
    const me = MeResponse.parse({ ...ME, workspaces: [ME.workspaces[1]] });

    expect(currentUserOf(me)).toEqual({ id: USER_ID, name: 'dev@physalis.local', kind: 'human', isCurrentUser: true });
    expect(selfActorIdOf(me)).toBeNull();
    expect(selfActorIdOf(MeResponse.parse({ ...ME, workspaces: [] }))).toBeNull();
    expect(currentUserOf(MeResponse.parse({ ...ME, workspaces: [] })).name).toBe('dev@physalis.local');
  });
});
