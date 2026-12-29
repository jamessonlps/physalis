import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { toRefOption } from '../mappers/comments';
import { fetchRefOptions, REF_OPTIONS_MAX, fetchRefSearch, mergeRefOptions } from './comments';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const STATUS = '00000000-0000-4000-8000-0000000000d1';
const ME = '00000000-0000-4000-8000-0000000000f1';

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

function listItem(index: number) {
  const hex = index.toString(16).padStart(12, '0');
  return {
    id: `00000000-0000-4000-8000-${hex}`,
    ref: `TASK-${String(index + 1)}`,
    title: `Task ${String(index + 1)}`,
    listId: LIST,
    parentTaskId: null,
    statusId: STATUS,
    statusGroup: 'not_started',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: 1,
    updatedByActorId: ME,
    updatedAt: '2026-11-08T15:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
  };
}

function listPage(from: number, count: number, nextCursor: string | null) {
  return json(200, { items: Array.from({ length: count }, (_, index) => listItem(from + index)), nextCursor, total: 1000 });
}

describe('[web-api:ref-options] ref suggestions', () => {
  it('[web-api:ref-options] the options come from the task list’s pages (open and closed), in order, with only the ref and the title', async () => {
    const { api, calls } = recordingClient(listPage(0, 2, null));

    const options = await fetchRefOptions(api, WS, LIST);

    expect(options).toEqual([
      { ref: 'TASK-1', title: 'Task 1' },
      { ref: 'TASK-2', title: 'Task 2' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain(`/api/workspaces/${WS}/lists/${LIST}/tasks?`);
    expect(calls[0]?.url).toContain('showClosed=true');
    expect(calls[0]?.url).toContain('limit=100');
    expect(calls[0]?.url).not.toContain('cursor=');
  });

  it('[web-api:ref-options] stops at 3 pages of 100 (at most 300), even with more cursors, without asking for the fourth', async () => {
    const { api, calls } = recordingClient(listPage(0, 100, 'c1'), listPage(100, 100, 'c2'), listPage(200, 100, 'c3'), listPage(300, 100, null));

    const options = await fetchRefOptions(api, WS, LIST);

    expect(REF_OPTIONS_MAX).toBe(300);
    expect(options).toHaveLength(300);
    expect(options.at(-1)).toEqual({ ref: 'TASK-300', title: 'Task 300' });
    expect(calls).toHaveLength(3);
    expect(calls[1]?.url).toContain('cursor=c1');
    expect(calls[2]?.url).toContain('cursor=c2');
  });

  it('[web-api:ref-options] the server search for the typed term returns ref and title, and the suggestions join the list and the search without repeating the ref', async () => {
    const hit = { ...listItem(8), score: 1, snippet: null };
    const { api, calls } = recordingClient(json(200, { items: [hit, { ...listItem(0), score: 0.5, snippet: null }], nextCursor: null }));

    const found = await fetchRefSearch(api, WS, 'task 9');

    expect(found).toEqual([
      { ref: 'TASK-9', title: 'Task 9' },
      { ref: 'TASK-1', title: 'Task 1' },
    ]);
    expect(calls[0]?.url).toContain(`/api/workspaces/${WS}/search/tasks?`);
    expect(calls[0]?.url).toContain('q=task+9');
    expect(mergeRefOptions([{ ref: 'TASK-1', title: 'Task 1' }], found)).toEqual([
      { ref: 'TASK-1', title: 'Task 1' },
      { ref: 'TASK-9', title: 'Task 9' },
    ]);
    expect(mergeRefOptions([], [])).toEqual([]);
    expect(toRefOption({ ref: 'TASK-2', title: 'x', ...{ extra: 1 } })).toEqual({ ref: 'TASK-2', title: 'x' });
  });
});
