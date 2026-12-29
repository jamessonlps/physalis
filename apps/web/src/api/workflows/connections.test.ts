import { it, expect, describe } from 'vitest';
import { HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { createConnection } from './connections';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONNECTION = '00000000-0000-4000-8000-0000000000a1';
const CLAUDE = '00000000-0000-4000-8000-0000000000f2';
const SPACE = '00000000-0000-4000-8000-0000000000b1';
const ME_ID = '00000000-0000-4000-8000-0000000000e1';
const HIERARCHY = HierarchyOutput.parse({ spaces: [{ id: SPACE, name: 'Personal', folders: [], lists: [], docs: [] }] });

function fakeToken(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return `psp_${Array.from({ length: 43 }, () => alphabet.charAt(Math.floor(Math.random() * alphabet.length))).join('')}`;
}

const CONNECTION_SUMMARY = {
  id: CONNECTION,
  name: 'Claude Code on the laptop',
  kind: 'token',
  client: null,
  agent: { id: CLAUDE, name: 'Claude Code on the laptop' },
  createdBy: { id: ME_ID, name: 'John' },
  scopes: ['tasks:write'],
  places: [{ kind: 'space', id: SPACE, path: ['Personal'] }],
  createdAt: '2026-11-09T14:00:00.000Z',
  lastUsedAt: null,
  expiresAt: '2027-02-07T14:00:00.000Z',
  revokedAt: null,
  openPeriod: null,
};

function recorder(body: unknown, status: number) {
  const seen: { url: string; method: string; body: unknown }[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    },
  });
  return { api, seen };
}

describe('[web:connections] creating a connection', () => {
  it('[web:connections] the request goes to /connections with the permissions, the places and the validity; the text comes once', async () => {
    const secret = fakeToken();
    const { api, seen } = recorder({ token: secret, connection: CONNECTION_SUMMARY }, 201);

    const created = await createConnection(api, WS, { name: 'Claude Code on the laptop', scopes: ['tasks:write'], places: [{ kind: 'space', id: SPACE }], expiresInDays: 90 }, HIERARCHY, ME_ID);

    expect(seen).toEqual([
      {
        url: `/api/workspaces/${WS}/connections`,
        method: 'POST',
        body: { name: 'Claude Code on the laptop', scopes: ['tasks:write'], places: [{ kind: 'space', id: SPACE }], expiresInDays: 90 },
      },
    ]);
    expect(created.secret).toBe(secret);
    expect(created.token).toMatchObject({ id: CONNECTION, kind: 'token', createdBy: { id: ME_ID, name: 'John', kind: 'human', isCurrentUser: true }, openPeriod: null, scopes: ['tasks:write'], places: [{ target: { kind: 'space', id: SPACE }, path: [{ id: SPACE, name: 'Personal', kind: 'space' }] }] });
    expect(JSON.stringify(created.token)).not.toContain(secret);
  });

  it('[web:connections] the idempotent repetition comes without the token text: the screen learns that the text was lost', async () => {
    const { api } = recorder({ connection: CONNECTION_SUMMARY }, 200);

    const created = await createConnection(api, WS, { name: 'Claude Code on the laptop', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: null }, null, ME_ID);

    expect(created.secret).toBeNull();
    expect(created.token.places[0]?.path).toEqual([{ id: SPACE, name: 'Personal', kind: 'space' }]);
  });

  it('[web:connections] a token text outside the psp_ format does not pass the contract', async () => {
    const { api } = recorder({ token: 'jms_short', connection: CONNECTION_SUMMARY }, 201);

    await expect(createConnection(api, WS, { name: 'x', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 30 }, null, ME_ID)).rejects.toThrow();
  });
});
