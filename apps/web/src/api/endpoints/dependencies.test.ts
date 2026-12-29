import { it, expect, describe } from 'vitest';
import { TaskLink } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchTaskLinks, fetchLinkCandidates, LINK_CANDIDATES_PAGE_SIZE } from './dependencies';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const OTHER_LIST = '00000000-0000-4000-8000-0000000000c2';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DONE = '00000000-0000-4000-8000-0000000000d2';
const OTHER_TODO = '00000000-0000-4000-8000-0000000000d3';
const TASK = '00000000-0000-4000-8000-000000000101';
const TASK_2 = '00000000-0000-4000-8000-000000000102';
const TASK_3 = '00000000-0000-4000-8000-000000000103';
const LINK_1 = '00000000-0000-4000-8000-000000000e01';
const LINK_2 = '00000000-0000-4000-8000-000000000e02';
const LINK_3 = '00000000-0000-4000-8000-000000000e03';

const linked = (id: string, ref: string, title: string, listId = LIST, statusId = TODO, statusGroup = 'not_started') => ({ id, ref, title, listId, statusId, statusGroup });
const A = linked(TASK_2, 'TASK-2', 'Buy paint');
const B = linked(TASK_3, 'TASK-10', 'Sand the wall', OTHER_LIST, OTHER_TODO);
const CLOSED = linked('00000000-0000-4000-8000-000000000104', 'TASK-4', 'Measure the room', LIST, DONE, 'closed');
const LINKS = [
  TaskLink.parse({ id: LINK_1, relation: 'blocked_by', task: A }),
  TaskLink.parse({ id: LINK_2, relation: 'blocks', task: B }),
  TaskLink.parse({ id: LINK_3, relation: 'related', task: CLOSED }),
];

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
    maxWriteAttempts: 1,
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

describe('[web-api:dependencies] links between tasks in the adapter', () => {
  it('[web-api:dependencies] reads the links and the candidates by ref, validates the responses and asks for the 100 candidates without a term', async () => {
    const { api, calls } = recordingClient(json(200, { taskId: TASK, items: LINKS }), json(200, { items: [A, B] }), json(200, { items: [{ id: 'x' }] }));

    expect(await fetchTaskLinks(api, WS, 'TASK-7')).toEqual(LINKS);
    expect(await fetchLinkCandidates(api, WS, 'TASK-7', '')).toEqual({ items: [A, B], hasMore: false });
    await expect(fetchLinkCandidates(api, WS, 'TASK-7', '')).rejects.toBeInstanceOf(ApiError);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/tasks/TASK-7/links`],
      ['GET', `/api/workspaces/${WS}/tasks/TASK-7/link-candidates?limit=100`],
      ['GET', `/api/workspaces/${WS}/tasks/TASK-7/link-candidates?limit=100`],
    ]);
  });

  it('[web-api:link-candidates-search] only a full page says there are more tasks', async () => {
    const page = (count: number) => json(200, { items: Array.from({ length: count }, (_, index) => ({ ...A, id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, ref: `TASK-${String(index + 1)}` })) });
    const { api } = recordingClient(page(LINK_CANDIDATES_PAGE_SIZE), page(LINK_CANDIDATES_PAGE_SIZE - 1), page(0));

    expect((await fetchLinkCandidates(api, WS, 'TASK-7', '')).hasMore).toBe(true);
    expect((await fetchLinkCandidates(api, WS, 'TASK-7', 'x')).hasMore).toBe(false);
    expect((await fetchLinkCandidates(api, WS, 'TASK-7', 'y')).hasMore).toBe(false);
  });
});
