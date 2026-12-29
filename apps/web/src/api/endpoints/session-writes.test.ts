import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { fetchSessionWritesPage } from './session-writes';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SESSION = '00000000-0000-4000-8000-000000000301';
const SPACE = '00000000-0000-4000-8000-0000000000a1';

let sequence = 0;

function id(prefix: string): string {
  sequence += 1;
  return `${prefix}-0000-4000-8000-${String(sequence).padStart(12, '0')}`.padStart(36, '0');
}

type Target = { kind: string; ref?: string | null; name: string; spaceId?: string | null; folderId?: string | null; listId?: string | null };

function write(operation: string, target: Target, changes: unknown[] = [], overrides: Record<string, unknown> = {}) {
  const targetId = id('00000000');
  return {
    id: id('00000000'),
    operation,
    createdAt: '2026-11-09T14:12:30.000Z',
    target: { id: targetId, ref: null, spaceId: null, folderId: null, listId: null, ...target },
    changes,
    ...overrides,
  };
}

describe('session writes', () => {

  it('a response outside the contract (an operation or target the contract does not know, without nextCursor) does not reach the screen', async () => {
    const respond = (body: unknown) => createApiClient({ fetch: () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })) });

    await expect(fetchSessionWritesPage(respond({ items: [write('delete_task', { kind: 'task', name: 'x' })], nextCursor: null }), WS, SESSION, null)).rejects.toMatchObject({
      kind: 'invalid-response',
    });
    await expect(fetchSessionWritesPage(respond({ items: [write('create_task', { kind: 'epic', name: 'x' })], nextCursor: null }), WS, SESSION, null)).rejects.toMatchObject({
      kind: 'invalid-response',
    });
    await expect(fetchSessionWritesPage(respond({ items: [], totals: [] }), WS, SESSION, null)).rejects.toMatchObject({ kind: 'invalid-response' });
    await expect(fetchSessionWritesPage(respond({ items: [], nextCursor: null }), WS, SESSION, null)).rejects.toMatchObject({ kind: 'invalid-response' });
    await expect(fetchSessionWritesPage(respond({ items: [], nextCursor: null, totals: [{ operation: 'create_task', count: 0 }] }), WS, SESSION, null)).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });
});

describe('[web-api:session-with-agent-doc] the agent doc in the session', () => {
  const doc = (operation: string, location: { spaceId: string; folderId?: string | null; listId?: string | null }, ref = 'DOC-3') =>
    write(operation, { kind: 'doc', ref, name: 'Meeting notes', folderId: null, listId: null, ...location });

  it('[web-api:session-with-agent-doc] a doc write with a task ref (or the reverse) is not in the contract', async () => {
    const respond = (body: unknown) => createApiClient({ fetch: () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })) });

    await expect(fetchSessionWritesPage(respond({ items: [doc('create_doc', { spaceId: SPACE }, 'NOTE-1')], nextCursor: null }), WS, SESSION, null)).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });
});
