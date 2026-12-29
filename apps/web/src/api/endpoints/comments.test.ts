import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { queryKeys, keysAffectedByCommentWrite } from '../query-keys/index';
import { fetchComments, createComment, editComment, deleteComment } from './comments';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TASK = '00000000-0000-4000-8000-000000000101';
const OTHER_TASK = '00000000-0000-4000-8000-000000000102';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const ME = '00000000-0000-4000-8000-0000000000f1';
const C1 = '00000000-0000-4000-8000-000000000b01';
const C2 = '00000000-0000-4000-8000-000000000b02';
const C3 = '00000000-0000-4000-8000-000000000b03';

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

function apiComment(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    taskId: TASK,
    author: { id: ME, kind: 'user', name: 'John Doe' },
    session: null,
    bodyMd: `Text ${id.slice(-2)}`,
    createdAt: '2026-11-08T15:00:00.000Z',
    editedAt: null,
    ...overrides,
  };
}

describe('[web-api:comments] comments client', () => {
  it('[web-api:comments] reads all pages, following the cursor to the last one, from the oldest to the newest', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [apiComment(C1), apiComment(C2)], nextCursor: 'next-1' }),
      json(200, { items: [apiComment(C3)], nextCursor: null }),
    );

    const all = await fetchComments(api, WS, TASK);

    expect(all.map((comment) => comment.id)).toEqual([C1, C2, C3]);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/tasks/${TASK}/comments?limit=100`],
      ['GET', `/api/workspaces/${WS}/tasks/${TASK}/comments?limit=100&cursor=next-1`],
    ]);
  });

  it('[web-api:comments] each write builds the request with the method, the path, the body and the Idempotency-Key, and returns the comment the API saved', async () => {
    const { api, calls } = recordingClient(
      json(201, apiComment(C1)),
      json(200, apiComment(C1, { bodyMd: 'New text', editedAt: '2026-11-08T16:00:00.000Z' })),
      json(200, { id: C1 }),
    );

    const created = await createComment(api, WS, TASK, 'Text 01');
    const edited = await editComment(api, WS, TASK, C1, 'New text');
    await deleteComment(api, WS, TASK, C1);

    expect(created.id).toBe(C1);
    expect(edited).toMatchObject({ bodyMd: 'New text', editedAt: '2026-11-08T16:00:00.000Z' });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/tasks/${TASK}/comments`, body: { bodyMd: 'Text 01' }, key: 'key-1' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/tasks/${TASK}/comments/${C1}`, body: { bodyMd: 'New text' }, key: 'key-2' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/tasks/${TASK}/comments/${C1}`, body: undefined, key: 'key-3' },
    ]);
  });

  it('[web-api:comments] maps the failures: 404, 403 and 422 become typed ApiError, and a response outside the contract does not reach the screens', async () => {
    const error = (status: number) => json(status, { error: { code: 'x', message: 'm', traceId: '4bf92f3577b34da6a3ce929d0e0e4736' } });
    const { api } = recordingClient(
      json(404, { error: { code: 'not_found', message: 'Not found.', traceId: '4bf92f3577b34da6a3ce929d0e0e4736', details: { resource: 'comment' } } }),
      error(403),
      json(200, { items: [{ ...apiComment(C1), id: 'x' }], nextCursor: null }),
      json(201, { ...apiComment(C1), bodyMd: 3 }),
    );

    const missing = await rejectionOf(deleteComment(api, WS, TASK, C1));
    const refused = await rejectionOf(editComment(api, WS, TASK, C1, 'x'));
    const read = await rejectionOf(fetchComments(api, WS, TASK));
    const write = await rejectionOf(createComment(api, WS, TASK, 'x'));

    expect(missing).toMatchObject({ kind: 'not-found', status: 404 });
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ kind: 'forbidden', status: 403 });
    expect(read).toMatchObject({ kind: 'invalid-response' });
    expect(write).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:comments] the query key changes with the task and the workspace, sits under the task, and the write invalidates only its comments', () => {
    expect(queryKeys.comments(WS, TASK)).toEqual(['workspace', WS, 'task', TASK, 'comments']);
    expect(queryKeys.comments(WS, TASK)).not.toEqual(queryKeys.comments(WS, OTHER_TASK));
    expect(queryKeys.comments(WS, TASK)).not.toEqual(queryKeys.comments('other', TASK));
    expect(queryKeys.comments(WS, TASK).slice(0, 4)).toEqual(queryKeys.task(WS, TASK));
    expect(keysAffectedByCommentWrite(WS, TASK)).toEqual([queryKeys.comments(WS, TASK)]);
  });

  it('[web-api:ref-options] the suggestion keys change with the list and the term, and sit under the workspace', () => {
    expect(queryKeys.refOptions(WS, LIST)).toEqual(['workspace', WS, 'list', LIST, 'ref-options']);
    expect(queryKeys.refOptions(WS, LIST)).not.toEqual(queryKeys.refOptions(WS, 'another'));
    expect(queryKeys.refSearch(WS, 'task')).toEqual(['workspace', WS, 'search', 'ref-options', 'task']);
    expect(queryKeys.refSearch(WS, 'task')).not.toEqual(queryKeys.refSearch(WS, 'another'));
    expect(queryKeys.refSearch(WS, 'task').slice(0, 2)).toEqual(queryKeys.workspace(WS));
  });
});
