import { ErrorResponse, ListNotificationsOutput, MarkNotificationsReadResponse, Notification, notFound, UnreadCountOutput, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, steppingClock, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const NOTIFICATION_ID = '019a0000-0000-7000-8000-000000006001';
const KEY = { 'Idempotency-Key': 'notification-1' };
const NOW = new Date('2026-11-06T12:00:00.000Z');

const NOTIFICATION = Notification.parse({
  id: NOTIFICATION_ID,
  taskId: TASK.id,
  taskRef: TASK.ref,
  taskTitle: TASK.title,
  fireAt: '2026-11-06T11:00:00.000Z',
  sentAt: '2026-11-06T11:30:00.000Z',
  recovered: true,
  readAt: null,
});
const MARKED = MarkNotificationsReadResponse.parse({ marked: 2 });

function send(method: string, url: string, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [url, { method, headers }];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listNotifications = vi.fn<ApiCore['listNotifications']>(() => Promise.resolve({ items: [NOTIFICATION], nextCursor: 'next' }));
  const countUnreadNotifications = vi.fn<ApiCore['countUnreadNotifications']>(() => Promise.resolve({ unread: 3 }));
  const markNotificationRead = vi.fn<ApiCore['markNotificationRead']>(() => Promise.resolve({ response: MARKED, replayed: false }));
  const markAllNotificationsRead = vi.fn<ApiCore['markAllNotificationsRead']>(() => Promise.resolve({ response: MARKED, replayed: false }));
  const markTaskNotificationsRead = vi.fn<ApiCore['markTaskNotificationsRead']>(() => Promise.resolve({ response: MARKED, replayed: false }));
  const core = { listNotifications, countUnreadNotifications, markNotificationRead, markAllNotificationsRead, markTaskNotificationsRead, ...overrides };
  return {
    ...createTestApp({ core, clock: steppingClock(NOW, 0) }),
    listNotifications,
    countUnreadNotifications,
    markNotificationRead,
    markAllNotificationsRead,
    markTaskNotificationsRead,
  };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:notifications] list, count and marks', () => {
  it('[api:notifications] GET /notifications passes the cursor and the limit (and nothing when they are not sent) and returns the page', async () => {
    const { app, listNotifications } = create();

    const first = await app.request(...send('GET', `${BASE}/notifications`, BEARER));
    const next = await app.request(...send('GET', `${BASE}/notifications?cursor=next&limit=10`, BEARER));

    expect(first.status).toBe(200);
    expect(ListNotificationsOutput.parse(await first.json())).toEqual({ items: [NOTIFICATION], nextCursor: 'next' });
    expect(listNotifications).toHaveBeenNthCalledWith(1, ctxOf(first), {});
    expect(listNotifications).toHaveBeenNthCalledWith(2, ctxOf(next), { cursor: 'next', limit: 10 });
  });

  it('[api:notifications] a limit outside 1 to 100 gives 422 on query.limit, and a tampered cursor comes back from the core as 422 on cursor', async () => {
    const { app, listNotifications } = create();
    const tampered = create({ listNotifications: () => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'invalid_cursor' }]))) });

    const zero = await issuesOf(await app.request(...send('GET', `${BASE}/notifications?limit=0`, BEARER)));
    const many = await issuesOf(await app.request(...send('GET', `${BASE}/notifications?limit=101`, BEARER)));
    const cursor = await issuesOf(await tampered.app.request(...send('GET', `${BASE}/notifications?cursor=tampered`, BEARER)));

    expect(zero.map((issue) => issue.path)).toEqual([['query', 'limit']]);
    expect(many.map((issue) => issue.path)).toEqual([['query', 'limit']]);
    expect(cursor).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    expect(listNotifications).not.toHaveBeenCalled();
  });

  it('[api:notifications] GET /notifications/unread-count returns the count', async () => {
    const { app, countUnreadNotifications } = create();

    const response = await app.request(...send('GET', `${BASE}/notifications/unread-count`, BEARER));

    expect(response.status).toBe(200);
    expect(UnreadCountOutput.parse(await response.json())).toEqual({ unread: 3 });
    expect(countUnreadNotifications).toHaveBeenCalledWith(ctxOf(response));
  });

  it('[api:notifications] marking one, all and the ones of the task pass the key and the clock, return how many changed and signal the repeat', async () => {
    const { app, markNotificationRead, markAllNotificationsRead, markTaskNotificationsRead } = create();
    const replayed = { response: MARKED, replayed: true } as const;
    const replay = create({
      markNotificationRead: () => Promise.resolve(replayed),
      markAllNotificationsRead: () => Promise.resolve(replayed),
      markTaskNotificationsRead: () => Promise.resolve(replayed),
    });
    const urls = [`${BASE}/notifications/${NOTIFICATION_ID}/read`, `${BASE}/notifications/read-all`, `${BASE}/tasks/TASK-1/notifications/read`];

    const responses = [];
    for (const url of urls) responses.push(await app.request(...send('POST', url)));
    const again = [];
    for (const url of urls) again.push(await replay.app.request(...send('POST', url)));

    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Idempotency-Replayed')).toBeNull();
      expect(MarkNotificationsReadResponse.parse(await response.json())).toEqual({ marked: 2 });
    }
    for (const response of again) expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(markNotificationRead).toHaveBeenCalledWith(ctxOf(responses[0] ?? new Response()), NOTIFICATION_ID, 'notification-1', NOW);
    expect(markAllNotificationsRead).toHaveBeenCalledWith(ctxOf(responses[1] ?? new Response()), 'notification-1', NOW);
    expect(markTaskNotificationsRead).toHaveBeenCalledWith(ctxOf(responses[2] ?? new Response()), 'TASK-1', 'notification-1', NOW);
  });

  it('[api:notifications] marking without a key or with an id that is not a UUID gives 422 without calling the core; a notification or task that does not exist gives 404', async () => {
    const { app, markNotificationRead, markAllNotificationsRead } = create();
    const missing = create({
      markNotificationRead: () => Promise.reject(new DomainFailure(notFound('notification'))),
      markTaskNotificationsRead: () => Promise.reject(new DomainFailure(notFound('task'))),
    });

    const noKey = await issuesOf(await app.request(...send('POST', `${BASE}/notifications/read-all`, BEARER)));
    const badId = await issuesOf(await app.request(...send('POST', `${BASE}/notifications/not-a-uuid/read`)));
    const notification = await missing.app.request(...send('POST', `${BASE}/notifications/${NOTIFICATION_ID}/read`));
    const task = await missing.app.request(...send('POST', `${BASE}/tasks/TASK-9/notifications/read`));

    expect(noKey).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(badId).toEqual([{ path: ['path', 'notificationId'], code: 'invalid_format' }]);
    expect([markNotificationRead, markAllNotificationsRead].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
    expect(notification.status).toBe(404);
    expect(ErrorResponse.parse(await notification.json()).error.details).toEqual({ resource: 'notification' });
    expect(task.status).toBe(404);
    expect(ErrorResponse.parse(await task.json()).error.details).toEqual({ resource: 'task' });
  });

  it('[api:notifications] without a session the five routes give 401', async () => {
    const { app } = create();
    const urls: [string, string][] = [
      ['GET', `${BASE}/notifications`],
      ['GET', `${BASE}/notifications/unread-count`],
      ['POST', `${BASE}/notifications/read-all`],
      ['POST', `${BASE}/notifications/${NOTIFICATION_ID}/read`],
      ['POST', `${BASE}/tasks/TASK-1/notifications/read`],
    ];
    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
  });
});
