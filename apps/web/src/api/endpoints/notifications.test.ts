import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { fetchUnreadCount, markNotificationRead, markAllNotificationsRead, markTaskNotificationsRead } from './notifications';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const N1 = '00000000-0000-4000-8000-000000000d01';

interface Call {
  method: string;
  url: string;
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
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('[web-api:notifications] notifications client', () => {

  it('[web-api:notifications] reads the unread count', async () => {
    const { api, calls } = recordingClient(json(200, { unread: 4 }));

    expect(await fetchUnreadCount(api, WS)).toBe(4);
    expect(calls.map((call) => call.url)).toEqual([`/api/workspaces/${WS}/notifications/unread-count`]);
  });

  it('[web-api:notifications] the three mark actions build the request with the Idempotency-Key and return how many changed', async () => {
    const { api, calls } = recordingClient(json(200, { marked: 1 }), json(200, { marked: 3 }), json(200, { marked: 0 }));

    const one = await markNotificationRead(api, WS, N1);
    const all = await markAllNotificationsRead(api, WS);
    const task = await markTaskNotificationsRead(api, WS, 'TASK-7');

    expect([one, all, task]).toEqual([1, 3, 0]);
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/notifications/${N1}/read`, key: 'key-1' },
      { method: 'POST', url: `/api/workspaces/${WS}/notifications/read-all`, key: 'key-2' },
      { method: 'POST', url: `/api/workspaces/${WS}/tasks/TASK-7/notifications/read`, key: 'key-3' },
    ]);
  });
});
