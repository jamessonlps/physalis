import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { proposalFailureOf } from '../presenters/chat-proposals';
import { acceptOutcome, discardOutcome } from './chat-proposals';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const PROPOSAL = '019a0000-0000-7000-8000-000000000d01';
const LIST = '019a0000-0000-7000-8000-000000000d02';
const T1 = '019a0000-0000-7000-8000-000000000d03';
const T2 = '019a0000-0000-7000-8000-000000000d04';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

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
const errorBody = (code: string, issues: { path: (string | number)[]; code: string }[] = []) => ({ error: { code, message: 'x', traceId: TRACE, details: { issues } } });

const ACCEPTED = { state: 'accepted', listId: LIST, tasks: [{ id: T1, ref: 'TASK-41', title: 'Buy coffee' }, { id: T2, ref: 'TASK-42', title: 'Call the bank' }] } as const;
const DISCARDED = { state: 'discarded', listId: null, tasks: [] } as const;

describe('[web-api:chat-proposal-client] accept and discard the task proposal', () => {

  it('[web-api:chat-proposal-client] the proposal_decided error is typed as already decided; 404 is not found; the rest carries the trace', async () => {
    const decided = errorBody('validation', [{ path: ['proposalId'], code: 'proposal_decided' }]);
    const range = errorBody('validation', [{ path: ['taskIndexes', 0], code: 'index_out_of_range' }]);
    const fileGone = errorBody('validation', [{ path: ['taskIndexes', 0], code: 'proposal_file_unavailable' }]);
    const { api } = recordingClient(
      json(422, decided),
      json(422, decided),
      json(404, errorBody('not_found')),
      json(422, fileGone),
      json(422, range),
      json(500, errorBody('internal')),
    );
    expect(await acceptOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] })).toMatchObject({ ok: false, reason: 'decided' });
    expect(await discardOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL)).toMatchObject({ ok: false, reason: 'decided' });
    expect(await acceptOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] })).toMatchObject({ ok: false, reason: 'not-found' });
    expect(await acceptOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] })).toMatchObject({ ok: false, reason: 'file-unavailable' });
    expect(await acceptOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [9] })).toMatchObject({ ok: false, reason: 'failed', traceId: TRACE });
    const last = await discardOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL);
    expect(last).toMatchObject({ ok: false, reason: 'failed' });
    expect(last.ok ? null : last.error).toBeInstanceOf(ApiError);
  });

  it('[web-api:chat-proposal-client] the good result is ok; an error that is not from the API is a failure without a trace, and an API 404 without a body is also not found', async () => {
    const { api } = recordingClient(json(200, { proposalId: PROPOSAL, outcome: ACCEPTED }), json(200, { proposalId: PROPOSAL, outcome: DISCARDED }));
    expect(await acceptOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0, 1] })).toEqual({ ok: true, outcome: ACCEPTED });
    expect(await discardOutcome(api, WS, CONVERSATION, MESSAGE, PROPOSAL)).toEqual({ ok: true, outcome: DISCARDED });
    expect(proposalFailureOf(new Error('x'))).toEqual({ reason: 'failed', traceId: null });
    expect(proposalFailureOf(new ApiError({ kind: 'not-found', status: 404, traceId: null }))).toEqual({ reason: 'not-found' });
    expect(proposalFailureOf(new ApiError({ kind: 'unavailable', status: null, traceId: null }))).toEqual({ reason: 'failed', traceId: null });
  });
});
