import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { queryKeys, keysAffectedByNotificationRead } from '../query-keys/index';
import {
  fetchNotificationsPage,
  NOTIFICATIONS_PAGE_SIZE,
  NOTIFICATIONS_POLL_MS,
  UNREAD_COUNT_POLL,
  NOTIFICATIONS_LIST_POLL,
  shouldMarkTaskRead,
} from './notifications';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const TASK = '00000000-0000-4000-8000-000000000101';
const N1 = '00000000-0000-4000-8000-000000000d01';
const N2 = '00000000-0000-4000-8000-000000000d02';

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
  it('[web-api:notifications] reads the first page and the next one by cursor, with read coming from readAt', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [apiNotification()], nextCursor: 'next' }),
      json(200, { items: [apiNotification({ id: N2, readAt: '2026-11-19T13:00:00.000Z', recovered: false })], nextCursor: null }),
    );

    const first = await fetchNotificationsPage(api, WS, null);
    const second = await fetchNotificationsPage(api, WS, first.nextCursor);

    expect(first).toEqual({
      items: [{ id: N1, taskRef: 'TASK-7', taskTitle: 'Review the contract', fireAt: '2026-11-19T12:00:00.000Z', sentAt: '2026-11-19T12:30:00.000Z', recovered: true, read: false }],
      nextCursor: 'next',
    });
    expect(second.items[0]).toMatchObject({ id: N2, read: true, recovered: false });
    expect(second.nextCursor).toBeNull();
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/notifications?limit=20`],
      ['GET', `/api/workspaces/${WS}/notifications?limit=20&cursor=next`],
    ]);
  });

  it('[web-api:notifications-pagination] each page asks for the screen’s size and the previous one’s cursor, and the last one returns a null cursor', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [apiNotification()], nextCursor: 'c2' }),
      json(200, { items: [apiNotification({ id: N2 })], nextCursor: null }),
    );

    const first = await fetchNotificationsPage(api, WS, null);
    const last = await fetchNotificationsPage(api, WS, first.nextCursor);

    expect(NOTIFICATIONS_PAGE_SIZE).toBe(20);
    expect(first.nextCursor).toBe('c2');
    expect(last.nextCursor).toBeNull();
    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/notifications?limit=${String(NOTIFICATIONS_PAGE_SIZE)}`,
      `/api/workspaces/${WS}/notifications?limit=${String(NOTIFICATIONS_PAGE_SIZE)}&cursor=c2`,
    ]);
  });

  it('[web-api:notifications-pagination] the pages’ key sits under the notifications and outside the unread count', () => {
    expect(queryKeys.notificationPages(WS).slice(0, 3)).toEqual(queryKeys.notifications(WS));
    expect(queryKeys.notificationPages(WS)).not.toEqual(queryKeys.unreadCount(WS));
    expect(queryKeys.unreadCount(WS).slice(0, 4)).not.toEqual(queryKeys.notificationPages(WS));
    expect(queryKeys.notificationPages(WS)).not.toEqual(queryKeys.notificationPages(OTHER_WS));
    expect(keysAffectedByNotificationRead(WS)).toEqual([queryKeys.notifications(WS)]);
  });

  it('[web-api:notifications-reread] the bell and the list reread every 60 s with the window in view and when focus returns; only the bell does not take the person to the error screen', () => {
    expect(NOTIFICATIONS_POLL_MS).toBe(60_000);
    for (const options of [UNREAD_COUNT_POLL, NOTIFICATIONS_LIST_POLL]) {
      expect(options.refetchInterval).toBe(60_000);
      expect(options.refetchIntervalInBackground).toBe(false);
      expect(options.refetchOnWindowFocus).toBe(true);
    }
    expect(UNREAD_COUNT_POLL.meta).toEqual({ routeOnError: false });
    expect('meta' in NOTIFICATIONS_LIST_POLL).toBe(false);
  });

  it('[web-api:notifications-on-open] marks only with unread ones and a new task, and does not repeat the same one', () => {
    expect(shouldMarkTaskRead(0, 'TASK-7', null)).toBe(false);
    expect(shouldMarkTaskRead(2, 'TASK-7', null)).toBe(true);
    expect(shouldMarkTaskRead(2, 'TASK-7', 'TASK-7')).toBe(false);
    expect(shouldMarkTaskRead(2, 'TASK-8', 'TASK-7')).toBe(true);
    expect(shouldMarkTaskRead(0, 'TASK-8', 'TASK-7')).toBe(false);
  });

  it('[web-api:notifications] the keys belong to the workspace, the count sits under the notifications, and marking rereads both', () => {
    expect(queryKeys.notifications(WS)).toEqual(['workspace', WS, 'notifications']);
    expect(queryKeys.unreadCount(WS).slice(0, 3)).toEqual(queryKeys.notifications(WS));
    expect(queryKeys.notifications(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(queryKeys.notifications(WS)).not.toEqual(queryKeys.notifications(OTHER_WS));
    expect(keysAffectedByNotificationRead(WS)).toEqual([queryKeys.notifications(WS)]);
  });
});
