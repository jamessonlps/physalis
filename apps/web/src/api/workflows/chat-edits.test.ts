import { it, expect, describe } from 'vitest';
import type { ChatTaskEdit } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { undoEditFailureText, undoEditFailureOf, undoOccurrenceText } from '../presenters/chat-edits';
import { undoEdit, undoEditOutcome } from './chat-edits';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const EDIT_ID = '019a0000-0000-7000-8000-000000000e01';
const TASK = '019a0000-0000-7000-8000-000000000e02';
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
      calls.push({ method: init?.method ?? 'GET', url: urlOf(input), body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const errorBody = (code: string, details: unknown) => ({ error: { code, message: 'x', traceId: TRACE, details } });

const EDIT: ChatTaskEdit = {
  editId: EDIT_ID,
  taskId: TASK,
  ref: 'TASK-12',
  title: 'Review the contract',
  changes: [
    { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
    { field: 'dueDate', label: 'Due date', before: '—', after: '27/11/2026' },
  ],
  state: 'applied',
};

describe('[web-api:chat-edit-client] undo the Brain edit', () => {
  it('[web-api:chat-edit-client] undo sends a POST with no body and an Idempotency-Key, and returns the undone edit in the card format', async () => {
    const { api, calls } = recordingClient(json(200, { edit: { ...EDIT, state: 'undone' } }));
    const undone = await undoEdit(api, WS, CONVERSATION, MESSAGE, EDIT_ID);
    expect(undone).toEqual({ edit: { ...EDIT, state: 'undone' }, notice: null });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/messages/${MESSAGE}/edits/${EDIT_ID}/undo`, body: undefined, key: 'key-1' },
    ]);
  });

  it('[web-api:chat-edit-client] the typed error: a later change (422 edit_changed_after), what does not exist (404) and the rest, each with the card sentence; the outcome never rejects', async () => {
    const changed = recordingClient(json(422, errorBody('validation', { issues: [{ path: ['editId'], code: 'edit_changed_after' }] })));
    const outcome = await undoEditOutcome(changed.api, WS, CONVERSATION, MESSAGE, EDIT_ID);
    expect(outcome).toMatchObject({ ok: false, reason: 'changed-after' });
    expect(undoEditFailureText({ reason: 'changed-after' })).toBe("The task changed after this edit. Nothing was undone, so that change isn't lost.");

    const missing = recordingClient(json(404, errorBody('not_found', { resource: 'chat_message' })));
    expect(await undoEditOutcome(missing.api, WS, CONVERSATION, MESSAGE, EDIT_ID)).toMatchObject({ ok: false, reason: 'not-found' });
    expect(undoEditFailureText({ reason: 'not-found' })).toBe('This edit no longer exists.');

    const other = recordingClient(json(422, errorBody('validation', { issues: [{ path: ['editId'], code: 'other' }] })));
    expect(await undoEditOutcome(other.api, WS, CONVERSATION, MESSAGE, EDIT_ID)).toMatchObject({ ok: false, reason: 'failed', traceId: TRACE });
    expect(undoEditFailureOf(new Error('network'))).toEqual({ reason: 'failed', traceId: null });
    expect(undoEditFailureOf(new ApiError({ kind: 'forbidden', status: 403, traceId: TRACE }))).toEqual({ reason: 'failed', traceId: TRACE });
    expect(undoEditFailureText({ reason: 'failed', traceId: null })).toBe("Couldn't undo right now. Try again.");

    const ok = recordingClient(json(200, { edit: { ...EDIT, state: 'undone' } }));
    expect(await undoEditOutcome(ok.api, WS, CONVERSATION, MESSAGE, EDIT_ID)).toEqual({ ok: true, edit: { ...EDIT, state: 'undone' }, notice: null });
  });

  it('[web-api:chat-edit-client] the next occurrence that the edit created: the notice says whether it was archived along with it or kept; the card does not change', async () => {
    const occurrence = { taskId: TASK, ref: 'TASK-13', title: 'Pay the bill', outcome: 'kept' } as const;
    const kept = recordingClient(json(200, { edit: { ...EDIT, state: 'undone', occurrence } }));
    expect(await undoEditOutcome(kept.api, WS, CONVERSATION, MESSAGE, EDIT_ID)).toEqual({
      ok: true,
      edit: { ...EDIT, state: 'undone' },
      notice: 'The next occurrence TASK-13 changed after it was created and was kept.',
    });
    expect(undoOccurrenceText({ ...occurrence, outcome: 'archived' })).toBe('The next occurrence TASK-13, created by this edit, was archived.');
  });
});
