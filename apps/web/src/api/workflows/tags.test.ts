import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchTaskTags, deleteTag, setTaskTags } from '../endpoints/tags';
import { queryKeys, keysAffectedByTaskWrite } from '../query-keys/index';
import { tagKeys, keysAffectedByTagWrite, keysOfTagCatalog } from '../query-keys/tag';
import { viewKeys } from '../query-keys/view';
import { fetchTags, createTag, renameTag, setTagColor, isNameTaken } from './tags';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const TAG_A = '00000000-0000-4000-8000-000000000a01';
const TAG_B = '00000000-0000-4000-8000-000000000a02';
const TASK = '00000000-0000-4000-8000-000000000101';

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

describe('[web-api:tags] tags client', () => {
  it('[web-api:tags] reads the registry with each tag’s usage and a task’s tags, by ref or id', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [{ id: TAG_A, name: 'backend', color: 'blue', taskCount: 3 }] }),
      json(200, { items: [{ id: TAG_B, name: 'ui', color: 'pink' }] }),
    );

    const usage = await fetchTags(api, WS);
    const tags = await fetchTaskTags(api, WS, 'TASK-7');

    expect(usage).toEqual([{ id: TAG_A, name: 'backend', color: 'blue', taskCount: 3 }]);
    expect(tags).toEqual([{ id: TAG_B, name: 'ui', color: 'pink' }]);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/tags`],
      ['GET', `/api/workspaces/${WS}/tasks/TASK-7/tags`],
    ]);
  });

  it('[web-api:tags] each write builds the request with the method, the path, the body and the Idempotency-Key, and returns the tag the API saved', async () => {
    const { api, calls } = recordingClient(
      json(201, { id: TAG_A, name: 'backend', color: 'blue' }),
      json(200, { id: TAG_A, name: 'api', color: 'blue' }),
      json(200, { id: TAG_A, name: 'api', color: 'red' }),
      json(200, { id: TAG_A }),
      json(200, { id: TASK, ref: 'TASK-7', tagIds: [TAG_B, TAG_A] }),
    );

    const created = await createTag(api, WS, { name: 'backend', color: 'blue' });
    const renamed = await renameTag(api, WS, TAG_A, 'api');
    const recolored = await setTagColor(api, WS, TAG_A, 'red');
    await deleteTag(api, WS, TAG_A);
    const applied = await setTaskTags(api, WS, TASK, [TAG_B, TAG_A]);

    expect([created, renamed, recolored]).toEqual([
      { id: TAG_A, name: 'backend', color: 'blue' },
      { id: TAG_A, name: 'api', color: 'blue' },
      { id: TAG_A, name: 'api', color: 'red' },
    ]);
    expect(applied).toEqual([TAG_B, TAG_A]);
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/tags`, body: { name: 'backend', color: 'blue' }, key: 'key-1' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/tags/${TAG_A}`, body: { name: 'api' }, key: 'key-2' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/tags/${TAG_A}`, body: { color: 'red' }, key: 'key-3' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/tags/${TAG_A}`, body: undefined, key: 'key-4' },
      { method: 'PUT', url: `/api/workspaces/${WS}/tasks/${TASK}/tags`, body: { tagIds: [TAG_B, TAG_A] }, key: 'key-5' },
    ]);
  });

  it('[web-api:tags] a response outside the contract does not reach the screens', async () => {
    const { api } = recordingClient(json(200, { items: [{ id: 'x', name: 'a', color: 'blue', taskCount: 1 }] }), json(201, { id: TAG_A, name: 'a', color: 'magenta' }));

    const read = await rejectionOf(fetchTags(api, WS));
    const write = await rejectionOf(createTag(api, WS, { name: 'a', color: 'blue' }));

    expect(read).toBeInstanceOf(ApiError);
    expect(read).toMatchObject({ kind: 'invalid-response' });
    expect(write).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:tags] the keys change with the workspace and the task, and sit under the workspace and task prefix', () => {
    expect(tagKeys.all(WS)).toEqual(['workspace', WS, 'tags']);
    expect(tagKeys.all(WS)).not.toEqual(tagKeys.all(OTHER_WS));
    expect(tagKeys.task(WS, 'TASK-7')).toEqual(['workspace', WS, 'task', 'TASK-7', 'tags']);
    expect(tagKeys.task(WS, 'TASK-7')).not.toEqual(tagKeys.task(WS, 'TASK-8'));
    expect(tagKeys.task(WS, 'TASK-7').slice(0, 4)).toEqual(queryKeys.task(WS, 'TASK-7'));
    expect(tagKeys.all(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
  });

  it('[web-api:tags] a tag write invalidates the registry and everything that shows a chip (the pages, the tasks, "My work" and the searches); changing a task’s tags rereads only the extra registry', () => {
    expect(keysAffectedByTagWrite(WS)).toEqual([tagKeys.all(WS), viewKeys.all(WS), ...keysAffectedByTaskWrite(WS)]);
    expect(keysOfTagCatalog(WS)).toEqual([tagKeys.all(WS)]);
  });

  it('[web-api:tags] the 422 name_taken is recognized; another 422, another error and the one that is not from the API are not', () => {
    const taken = new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['name'], code: 'name_taken' }] });
    const other = new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['name'], code: 'too_small' }] });
    const conflict = new ApiError({ kind: 'conflict', status: 409, traceId: TRACE, reason: 'idempotency' });

    expect(isNameTaken(taken)).toBe(true);
    expect(isNameTaken(other)).toBe(false);
    expect(isNameTaken(conflict)).toBe(false);
    expect(isNameTaken(new Error('x'))).toBe(false);
  });
});
