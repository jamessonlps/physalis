import { it, expect, describe } from 'vitest';
import { Notification } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchUnreadCount } from '../endpoints/notifications';
import { toNotificationItem } from './notifications';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TASK = '00000000-0000-4000-8000-000000000101';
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

const apiNotification = (overrides: Record<string, unknown> = {}) => ({
  id: N1,
  taskId: TASK,
  taskRef: 'TASK-7',
  taskTitle: 'Review the contract',
  fireAt: '2026-11-19T12:00:00.000Z',
  sentAt: '2026-11-19T12:30:00.000Z',
  recovered: true,
  readAt: null,
  ...overrides,
});

describe('[web-api:notifications] notifications client', () => {

  it('[web-api:notifications] the adapter copies only the interface fields, and a response outside the contract does not reach the screens', async () => {
    expect(Object.keys(toNotificationItem(Notification.parse(apiNotification()))).sort()).toEqual(['fireAt', 'id', 'read', 'recovered', 'sentAt', 'taskRef', 'taskTitle']);
    const { api } = recordingClient(json(200, { unread: -1 }));
    const error = await fetchUnreadCount(api, WS).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'invalid-response' });
  });
});
