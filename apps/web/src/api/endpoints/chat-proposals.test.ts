import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { acceptProposal, discardProposal } from './chat-proposals';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const PROPOSAL = '019a0000-0000-7000-8000-000000000d01';
const LIST = '019a0000-0000-7000-8000-000000000d02';
const T1 = '019a0000-0000-7000-8000-000000000d03';
const T2 = '019a0000-0000-7000-8000-000000000d04';

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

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
        url: urlOf(input),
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

const ACCEPTED = { state: 'accepted', listId: LIST, tasks: [{ id: T1, ref: 'TASK-41', title: 'Buy coffee' }, { id: T2, ref: 'TASK-42', title: 'Call the bank' }] } as const;
const DISCARDED = { state: 'discarded', listId: null, tasks: [] } as const;
const BASE = `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/messages/${MESSAGE}/proposals/${PROPOSAL}`;

describe('[web-api:chat-proposal-client] accepting and discarding the task proposal', () => {
  it('[web-api:chat-proposal-client] accept sends POST with Idempotency-Key and the body only with the list and the indexes; returns the outcome with the refs', async () => {
    const { api, calls } = recordingClient(json(200, { proposalId: PROPOSAL, outcome: ACCEPTED }));
    const outcome = await acceptProposal(api, WS, CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0, 1] });
    expect(outcome).toEqual(ACCEPTED);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url.endsWith(`${BASE}/accept`)).toBe(true);
    expect(calls[0]?.key).toBe('key-1');
    expect(calls[0]?.body).toEqual({ listId: LIST, taskIndexes: [0, 1] });
  });

  it('[web-api:chat-proposal-client] discard sends POST with Idempotency-Key and no body; returns the discarded outcome', async () => {
    const { api, calls } = recordingClient(json(200, { proposalId: PROPOSAL, outcome: DISCARDED }));
    expect(await discardProposal(api, WS, CONVERSATION, MESSAGE, PROPOSAL)).toEqual(DISCARDED);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url.endsWith(`${BASE}/discard`)).toBe(true);
    expect(calls[0]?.key).toBe('key-1');
    expect(calls[0]?.body).toBeUndefined();
  });
});
