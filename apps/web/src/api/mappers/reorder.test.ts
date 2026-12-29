import { it, expect, describe } from 'vitest';
import { TaskId, StatusId } from '@physalis/contracts';

import { createApiClient, type ApiClient } from '../core/client';
import { sendReorder } from '../endpoints/reorder';
import { moveRequestOf, placementOf, type MoveIntent } from './reorder';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const TODO = StatusId.parse('00000000-0000-4000-8000-0000000000d1');
const DOING = StatusId.parse('00000000-0000-4000-8000-0000000000d2');
const DONE = StatusId.parse('00000000-0000-4000-8000-0000000000d3');
const A = TaskId.parse('00000000-0000-4000-8000-000000000301');
const B = TaskId.parse('00000000-0000-4000-8000-000000000302');
const C = TaskId.parse('00000000-0000-4000-8000-000000000303');
const D = TaskId.parse('00000000-0000-4000-8000-000000000304');

describe('the move request', () => {
  it('[web:move-on-board] the card dropped in another column becomes the request with the new status, the neighbor above and below and the drag revision', () => {
    const intent: MoveIntent = { taskId: A, toStatusId: DOING, beforeId: C, afterId: D };

    expect(moveRequestOf(intent, TODO, 3)).toEqual({
      taskId: A,
      body: { expectedRevision: 3, statusId: DOING, beforeTaskId: C, afterTaskId: D },
    });
  });

  it('[web:move-on-board] dropped at the top or at the end of the column, the end without a neighbor goes as null', () => {
    expect(moveRequestOf({ taskId: A, toStatusId: DOING, beforeId: null, afterId: C }, TODO, 3).body).toEqual({
      expectedRevision: 3,
      statusId: DOING,
      beforeTaskId: null,
      afterTaskId: C,
    });
    expect(moveRequestOf({ taskId: A, toStatusId: DOING, beforeId: D, afterId: null }, TODO, 3).body).toEqual({
      expectedRevision: 3,
      statusId: DOING,
      beforeTaskId: D,
      afterTaskId: null,
    });
  });

  it('[web:move-on-board] dropped in an empty column, or with a sort other than the manual one, the request carries both ends null and only the status', () => {
    expect(moveRequestOf({ taskId: A, toStatusId: DONE, beforeId: null, afterId: null }, TODO, 7).body).toEqual({
      expectedRevision: 7,
      statusId: DONE,
      beforeTaskId: null,
      afterTaskId: null,
    });
  });

  it('[web:move-on-board] the row reordered in the List (TaskReorder) carries no status: only the position between the neighbors', () => {
    expect(moveRequestOf({ taskId: B, beforeId: A, afterId: null }, TODO, 2)).toEqual({
      taskId: B,
      body: { expectedRevision: 2, beforeTaskId: A, afterTaskId: null },
    });
  });

  it('[web:move-on-board] dropped in the same column, the status does not go; without knowing the status the card is in, it goes', () => {
    expect(moveRequestOf({ taskId: A, toStatusId: TODO, beforeId: B, afterId: null }, TODO, 3).body).not.toHaveProperty('statusId');
    expect(moveRequestOf({ taskId: A, toStatusId: TODO, beforeId: B, afterId: null }, null, 3).body).toHaveProperty('statusId', TODO);
  });

  it('[web:move-on-board] the place in the column follows the API rule: after the one above, otherwise before the one below, otherwise at the end', () => {
    expect(placementOf(B, C)).toEqual({ kind: 'after', id: B });
    expect(placementOf(B, null)).toEqual({ kind: 'after', id: B });
    expect(placementOf(null, C)).toEqual({ kind: 'before', id: C });
    expect(placementOf(null, null)).toEqual({ kind: 'end' });
  });
});

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function harness(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      };
      calls.push(call);
      return Promise.resolve(handler(call));
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
}

const reorderUrl = (taskId: string) => `/api/workspaces/${WS}/tasks/${taskId}/reorder`;

function moved(id: string, statusId: string, revision: number) {
  return json(200, { id, ref: 'TASK-1', statusId, revision, spawnedRef: null });
}

describe('the reorder request', () => {
  it('[web:move-on-board] goes out as POST to /tasks/{id}/reorder with the move body and an Idempotency-Key', async () => {
    const { api, calls } = harness(() => moved(A, DOING, 4));
    const request = moveRequestOf({ taskId: A, toStatusId: DOING, beforeId: C, afterId: null }, TODO, 3);

    const outcome = await sendReorder(api, WS, request);

    expect(outcome).toEqual({ kind: 'moved', response: { id: A, ref: 'TASK-1', statusId: DOING, revision: 4, spawnedRef: null } });
    expect(calls).toEqual([
      { method: 'POST', url: reorderUrl(A), body: { expectedRevision: 3, statusId: DOING, beforeTaskId: C, afterTaskId: null }, key: 'key-1' },
    ]);
  });

  it('each move carries its own key, and the new attempt of a move repeats the same one', async () => {
    let attempts = 0;
    const { api, calls } = harness(() => {
      attempts += 1;
      return attempts === 1 ? json(503, {}) : moved(A, TODO, 4);
    });
    const request = moveRequestOf({ taskId: A, beforeId: B, afterId: null }, TODO, 3);

    await sendReorder(api, WS, request);
    await sendReorder(api, WS, request);

    expect(calls.map((call) => call.key)).toEqual(['key-1', 'key-1', 'key-2']);
  });

  it('the 409 says whether it was the order or the revision, and a task that disappeared or was archived becomes its end', async () => {
    const request = moveRequestOf({ taskId: A, beforeId: B, afterId: null }, TODO, 3);
    const outcomes = [
      await sendReorder(harness(() => apiError(409, 'conflict', { reason: 'order' })).api, WS, request),
      await sendReorder(harness(() => apiError(409, 'conflict', { reason: 'revision' })).api, WS, request),
      await sendReorder(harness(() => apiError(404, 'not_found', { resource: 'task' })).api, WS, request),
      await sendReorder(harness(() => apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] })).api, WS, request),
    ];

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['order', 'revision', 'not-found', 'archived']);
  });

  it('another error (another conflict reason, no permission, a failure that does not come from the API) goes on to the caller, with the traceId', async () => {
    const request = moveRequestOf({ taskId: A, beforeId: B, afterId: null }, TODO, 3);
    const idempotency = sendReorder(harness(() => apiError(409, 'conflict', { reason: 'idempotency' })).api, WS, request);
    const forbidden = sendReorder(harness(() => apiError(403, 'forbidden')).api, WS, request);
    const broken: ApiClient = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('local failure')) };

    await expect(idempotency).rejects.toMatchObject({ kind: 'conflict', reason: 'idempotency', traceId: TRACE });
    await expect(forbidden).rejects.toMatchObject({ kind: 'forbidden', traceId: TRACE });
    await expect(sendReorder(broken, WS, request)).rejects.toThrow('local failure');
  });
});
