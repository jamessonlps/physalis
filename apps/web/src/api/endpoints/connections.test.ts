import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { createConnectionBody, fetchConnections, revokeConnection, toApiPlace, updateConnection, updateConnectionBody } from './connections';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONNECTION = '00000000-0000-4000-8000-0000000000a1';
const CLAUDE = '00000000-0000-4000-8000-0000000000f2';
const SPACE = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

function summary(overrides: Record<string, unknown> = {}) {
  return {
    id: CONNECTION,
    name: 'Claude Code on the laptop',
    kind: 'token',
    client: null,
    agent: { id: CLAUDE, name: 'Claude Code on the laptop' },
    createdBy: { id: '00000000-0000-4000-8000-0000000000e1', name: 'John' },
    scopes: ['tasks:write'],
    places: [{ kind: 'space', id: SPACE, path: ['Personal'] }],
    createdAt: '2026-11-09T14:00:00.000Z',
    lastUsedAt: null,
    expiresAt: '2027-02-07T14:00:00.000Z',
    revokedAt: null,
    openPeriod: null,
    ...overrides,
  };
}

interface Seen {
  url: string;
  method: string;
  body: unknown;
  key: string | null;
}

function recorder(response: Response) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      return Promise.resolve(response.clone());
    },
  });
  return { api, seen };
}

describe('[web:connections] the connections of the workspace', () => {
  it('[web:connections] lists the connections by the contract schema, revoked ones included', async () => {
    const { api, seen } = recorder(new Response(JSON.stringify({ items: [summary(), summary({ id: '00000000-0000-4000-8000-0000000000a2', revokedAt: '2026-11-10T09:00:00.000Z' })] }), { status: 200 }));

    expect((await fetchConnections(api, WS)).items.map((item) => item.revokedAt)).toEqual([null, '2026-11-10T09:00:00.000Z']);
    expect(seen).toMatchObject([{ url: `/api/workspaces/${WS}/connections`, method: 'GET' }]);
  });

  it('[web:connections] the creation request carries the name, the permissions, the places and the validity in days, or null', () => {
    expect(createConnectionBody({ name: 'Claude Code', scopes: ['tasks:write', 'docs:write'], places: [{ kind: 'workspace' }], expiresInDays: 90 })).toEqual({
      name: 'Claude Code',
      scopes: ['tasks:write', 'docs:write'],
      places: [{ kind: 'workspace' }],
      expiresInDays: 90,
    });
    expect(createConnectionBody({ name: 'Reading', scopes: [], places: [{ kind: 'list', id: LIST }], expiresInDays: null })).toEqual({
      name: 'Reading',
      scopes: [],
      places: [{ kind: 'list', id: LIST }],
      expiresInDays: null,
    });
    expect(toApiPlace({ kind: 'space', id: SPACE })).toEqual({ kind: 'space', id: SPACE });
  });

  it('[web:connections] editing sends PATCH with the name, the permissions and the places, with an idempotency key, and returns the connection', async () => {
    const { api, seen } = recorder(new Response(JSON.stringify(summary({ name: 'Another name', scopes: [] })), { status: 200 }));

    const updated = await updateConnection(api, WS, CONNECTION, { name: 'Another name', scopes: [], places: [{ kind: 'space', id: SPACE }] });

    expect(updated.name).toBe('Another name');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: `/api/workspaces/${WS}/connections/${CONNECTION}`,
      method: 'PATCH',
      body: { name: 'Another name', scopes: [], places: [{ kind: 'space', id: SPACE }] },
    });
    expect(seen[0]?.key).toEqual(expect.any(String));
    expect(updateConnectionBody({ name: 'x', scopes: ['structure:write'], places: [{ kind: 'workspace' }] })).toEqual({ name: 'x', scopes: ['structure:write'], places: [{ kind: 'workspace' }] });
  });

  it('[web:connections] revoking sends DELETE with an idempotency key and returns the revoked connection; one that does not exist is the API not-found error', async () => {
    const ok = recorder(new Response(JSON.stringify(summary({ revokedAt: '2026-11-10T09:00:00.000Z' })), { status: 200 }));
    expect((await revokeConnection(ok.api, WS, CONNECTION)).revokedAt).toBe('2026-11-10T09:00:00.000Z');
    expect(ok.seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/connections/${CONNECTION}`, method: 'DELETE' });
    expect(ok.seen[0]?.key).toEqual(expect.any(String));

    const missing = recorder(new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', traceId: TRACE, details: { resource: 'connection' } } }), { status: 404 }));
    const error = await revokeConnection(missing.api, WS, CONNECTION).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'not-found', resource: 'connection' });
  });
});
