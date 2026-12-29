import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { queryKeys, keysAffectedByFavoriteWrite, keysAffectedByTaskWrite } from '../query-keys/index';
import { fetchFavorites, setListFavorite, setTaskFavorite } from './favorites';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9b2f5c1a-0d3e-4b6f-8a7c-2e1d0f9a8b7c';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';
const TASK_A = '00000000-0000-4000-8000-000000000101';
const TASK_B = '00000000-0000-4000-8000-000000000102';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const WHEN = '2026-11-16T12:00:00.000Z';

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
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

describe('[web-api:favorites] favorites client', () => {
  it('[web-api:favorites] reads the person favorites and validates the response by the contract', async () => {
    const output = { lists: [{ listId: LIST_IN_SPACE, favoritedAt: WHEN }], tasks: [{ taskId: TASK_A, ref: 'TASK-3', title: 'Review it', favoritedAt: WHEN }] };
    const { api, calls } = recordingClient(json(200, output), json(200, { lists: 'nothing', tasks: [] }));

    expect(await fetchFavorites(api, WS)).toEqual(output);
    const broken = await rejectionOf(fetchFavorites(api, WS));

    expect(calls[0]).toMatchObject({ method: 'GET', url: `/api/workspaces/${WS}/favorites` });
    expect(broken).toBeInstanceOf(ApiError);
    expect(broken).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:favorites] favoriting is PUT and unfavoriting is DELETE, on the list and on the task, each with the Idempotency-Key and no body', async () => {
    const { api, calls } = recordingClient(
      json(200, { kind: 'list', id: LIST_IN_SPACE, favorite: true }),
      json(200, { kind: 'list', id: LIST_IN_SPACE, favorite: false }),
      json(200, { kind: 'task', id: TASK_A, favorite: true }),
      json(200, { kind: 'task', id: TASK_A, favorite: false }),
    );

    const listOn = await setListFavorite(api, WS, LIST_IN_SPACE, true);
    const listOff = await setListFavorite(api, WS, LIST_IN_SPACE, false);
    const taskOn = await setTaskFavorite(api, WS, TASK_A, true);
    const taskOff = await setTaskFavorite(api, WS, TASK_A, false);

    expect([listOn.favorite, listOff.favorite, taskOn.favorite, taskOff.favorite]).toEqual([true, false, true, false]);
    expect(calls).toEqual([
      { method: 'PUT', url: `/api/workspaces/${WS}/favorites/lists/${LIST_IN_SPACE}`, body: undefined, key: 'key-1' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/favorites/lists/${LIST_IN_SPACE}`, body: undefined, key: 'key-2' },
      { method: 'PUT', url: `/api/workspaces/${WS}/favorites/tasks/${TASK_A}`, body: undefined, key: 'key-3' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/favorites/tasks/${TASK_A}`, body: undefined, key: 'key-4' },
    ]);
  });

  it('[web-api:favorites] the failures become typed ApiError: 404, 403 for the agent, 422 for the archived task and 409 for the key', async () => {
    const error = (status: number, code: string, details: unknown = {}) => json(status, { error: { code, message: 'x', traceId: TRACE, details } });
    const { api } = recordingClient(
      error(404, 'not_found', { resource: 'task' }),
      error(403, 'forbidden'),
      error(422, 'validation', { issues: [{ path: ['id'], code: 'task_archived' }] }),
      error(409, 'conflict', { reason: 'idempotency' }),
    );

    const missing = await rejectionOf(setTaskFavorite(api, WS, TASK_A, true));
    const denied = await rejectionOf(setListFavorite(api, WS, LIST_IN_SPACE, true));
    const archived = await rejectionOf(setTaskFavorite(api, WS, TASK_B, true));
    const clash = await rejectionOf(setTaskFavorite(api, WS, TASK_B, false));

    expect(missing).toMatchObject({ kind: 'not-found', status: 404, resource: 'task', traceId: TRACE });
    expect(denied).toMatchObject({ kind: 'forbidden', status: 403 });
    expect(archived).toMatchObject({ kind: 'validation', status: 422, issues: [{ path: ['id'], code: 'task_archived' }] });
    expect(clash).toMatchObject({ kind: 'conflict', status: 409, reason: 'idempotency' });
  });

  it('[web-api:favorites] the query key changes with the workspace and every favorite write invalidates it, and the task one too', () => {
    expect(queryKeys.favorites(WS)).not.toEqual(queryKeys.favorites(OTHER_WS));
    expect(queryKeys.favorites(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(keysAffectedByFavoriteWrite(WS)).toEqual([queryKeys.favorites(WS)]);
    expect(keysAffectedByFavoriteWrite(WS).some((key) => key.includes(OTHER_WS))).toBe(false);
    expect(keysAffectedByTaskWrite(WS)).toContainEqual(queryKeys.favorites(WS));
  });
});
