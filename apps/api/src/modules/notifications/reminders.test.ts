import { DeleteReminderResponse, ErrorResponse, forbidden, ListRemindersOutput, notFound, Reminder, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, steppingClock, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const REMINDER_ID = '019a0000-0000-7000-8000-000000005001';
const KEY = { 'Idempotency-Key': 'reminder-1' };
const NOW = new Date('2026-11-06T12:00:00.000Z');

const REMINDER = Reminder.parse({
  id: REMINDER_ID,
  taskId: TASK.id,
  trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' },
  fireAt: '2026-11-19T12:00:00.000Z',
  state: 'scheduled',
  sentAt: null,
  errorCode: null,
});
const DELETED = DeleteReminderResponse.parse({ id: REMINDER_ID });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listReminders = vi.fn<ApiCore['listReminders']>(() => Promise.resolve({ items: [REMINDER] }));
  const createReminder = vi.fn<ApiCore['createReminder']>(() => Promise.resolve({ response: REMINDER, replayed: false }));
  const deleteReminder = vi.fn<ApiCore['deleteReminder']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const retryReminder = vi.fn<ApiCore['retryReminder']>(() => Promise.resolve({ response: REMINDER, replayed: false }));
  const core = { listReminders, createReminder, deleteReminder, retryReminder, ...overrides };
  return { ...createTestApp({ core, clock: steppingClock(NOW, 0) }), listReminders, createReminder, deleteReminder, retryReminder };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:reminders] the four reminder routes', () => {
  it('[api:reminders] GET /tasks/{task}/reminders accepts the id and the ref and returns the reminders', async () => {
    const { app, listReminders } = create();

    const byId = await app.request(...send('GET', `${BASE}/tasks/${TASK.id}/reminders`, undefined, BEARER));
    const byRef = await app.request(...send('GET', `${BASE}/tasks/TASK-1/reminders`, undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(ListRemindersOutput.parse(await byId.json()).items).toEqual([REMINDER]);
    expect(byRef.status).toBe(200);
    expect(listReminders.mock.calls.map((call) => call[1])).toEqual([TASK.id, 'TASK-1']);
    expect(listReminders).toHaveBeenCalledWith(ctxOf(byId), TASK.id);
  });

  it('[api:reminders] POST /tasks/{task}/reminders gives 201 and passes the trigger, the key and the clock to the core; the repeat gives 200 with Idempotency-Replayed', async () => {
    const { app, createReminder } = create();
    const replay = create({ createReminder: () => Promise.resolve({ response: REMINDER, replayed: true }) });
    const at = { kind: 'at', at: '2026-11-20T09:30:00-03:00' };

    const created = await app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, { kind: 'before_due', daysBefore: 1, time: '09:00' }));
    const second = await app.request(...send('POST', `${BASE}/tasks/${TASK.id}/reminders`, at));
    const replayed = await replay.app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, at));

    expect(created.status).toBe(201);
    expect(created.headers.get('Idempotency-Replayed')).toBeNull();
    expect(Reminder.parse(await created.json())).toEqual(REMINDER);
    expect(createReminder).toHaveBeenCalledWith(ctxOf(created), 'TASK-1', { kind: 'before_due', daysBefore: 1, time: '09:00' }, 'reminder-1', NOW);
    expect(second.status).toBe(201);
    expect(createReminder.mock.calls[1]?.[2]).toEqual(at);
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:reminders] DELETE and retry give 200 with the result, pass the id, the key and the clock, and signal the repeat', async () => {
    const { app, deleteReminder, retryReminder } = create();
    const replay = create({
      deleteReminder: () => Promise.resolve({ response: DELETED, replayed: true }),
      retryReminder: () => Promise.resolve({ response: REMINDER, replayed: true }),
    });

    const deleted = await app.request(...send('DELETE', `${BASE}/reminders/${REMINDER_ID}`));
    const retried = await app.request(...send('POST', `${BASE}/reminders/${REMINDER_ID}/retry`));
    const deletedAgain = await replay.app.request(...send('DELETE', `${BASE}/reminders/${REMINDER_ID}`));
    const retriedAgain = await replay.app.request(...send('POST', `${BASE}/reminders/${REMINDER_ID}/retry`));

    expect(deleted.status).toBe(200);
    expect(deleted.headers.get('Idempotency-Replayed')).toBeNull();
    expect(DeleteReminderResponse.parse(await deleted.json())).toEqual({ id: REMINDER_ID });
    expect(deleteReminder).toHaveBeenCalledWith(ctxOf(deleted), REMINDER_ID, 'reminder-1', NOW);
    expect(retried.status).toBe(200);
    expect(retried.headers.get('Idempotency-Replayed')).toBeNull();
    expect(Reminder.parse(await retried.json())).toEqual(REMINDER);
    expect(retryReminder).toHaveBeenCalledWith(ctxOf(retried), REMINDER_ID, 'reminder-1', NOW);
    expect(deletedAgain.headers.get('Idempotency-Replayed')).toBe('true');
    expect(retriedAgain.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:reminders] an invalid request gives 422 on the path, without calling the core: a trigger outside the contract, an id that is not a UUID and a write without a key', async () => {
    const { app, createReminder, deleteReminder, retryReminder } = create();

    const badTime = await issuesOf(await app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, { kind: 'before_due', daysBefore: 1, time: '9:5' })));
    const noZone = await issuesOf(await app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, { kind: 'at', at: '2026-11-20T09:30:00' })));
    const mixed = await issuesOf(await app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, { kind: 'at', at: '2026-11-20T09:30:00Z', time: '09:00' })));
    const badId = await issuesOf(await app.request(...send('DELETE', `${BASE}/reminders/not-a-uuid`)));
    const badRetry = await issuesOf(await app.request(...send('POST', `${BASE}/reminders/not-a-uuid/retry`)));
    const noKey = await issuesOf(await app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, { kind: 'at', at: '2026-11-20T09:30:00Z' }, BEARER)));

    expect(badTime.map((issue) => issue.path)).toEqual([['body', 'time']]);
    expect(noZone.map((issue) => issue.path)).toEqual([['body', 'at']]);
    expect(mixed.map((issue) => issue.path)).toEqual([['body']]);
    expect(badId).toEqual([{ path: ['path', 'reminderId'], code: 'invalid_format' }]);
    expect(badRetry).toEqual([{ path: ['path', 'reminderId'], code: 'invalid_format' }]);
    expect(noKey).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect([createReminder, deleteReminder, retryReminder].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:reminders] the refusals of the core arrive with path and code (422) and what does not exist gives 404 for the resource; an agent gets 403', async () => {
    const refusal = (path: (string | number)[], code: string) => () => Promise.reject(new DomainFailure(validation([{ path, code }])));
    const past = create({ createReminder: refusal(['trigger', 'at'], 'in_the_past') });
    const noDue = create({ createReminder: refusal(['trigger'], 'due_date_required') });
    const archived = create({ createReminder: refusal(['taskId'], 'task_archived') });
    const notFailed = create({ retryReminder: refusal(['reminderId'], 'not_failed') });
    const missing = create({
      listReminders: () => Promise.reject(new DomainFailure(notFound('task'))),
      deleteReminder: () => Promise.reject(new DomainFailure(notFound('reminder'))),
    });
    const agent = create({ createReminder: () => Promise.reject(new DomainFailure(forbidden())) });
    const body = { kind: 'at', at: '2026-11-20T09:30:00Z' };

    expect(await issuesOf(await past.app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, body)))).toEqual([{ path: ['trigger', 'at'], code: 'in_the_past' }]);
    expect(await issuesOf(await noDue.app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, body)))).toEqual([{ path: ['trigger'], code: 'due_date_required' }]);
    expect(await issuesOf(await archived.app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, body)))).toEqual([{ path: ['taskId'], code: 'task_archived' }]);
    expect(await issuesOf(await notFailed.app.request(...send('POST', `${BASE}/reminders/${REMINDER_ID}/retry`)))).toEqual([{ path: ['reminderId'], code: 'not_failed' }]);
    const task = await missing.app.request(...send('GET', `${BASE}/tasks/TASK-9/reminders`, undefined, BEARER));
    const reminder = await missing.app.request(...send('DELETE', `${BASE}/reminders/${REMINDER_ID}`));
    expect(task.status).toBe(404);
    expect(ErrorResponse.parse(await task.json()).error.details).toEqual({ resource: 'task' });
    expect(reminder.status).toBe(404);
    expect(ErrorResponse.parse(await reminder.json()).error.details).toEqual({ resource: 'reminder' });
    expect((await agent.app.request(...send('POST', `${BASE}/tasks/TASK-1/reminders`, body))).status).toBe(403);
  });

  it('[api:reminders] without a session the four routes give 401', async () => {
    const { app } = create();
    const urls: [string, string][] = [
      ['GET', `${BASE}/tasks/TASK-1/reminders`],
      ['POST', `${BASE}/tasks/TASK-1/reminders`],
      ['DELETE', `${BASE}/reminders/${REMINDER_ID}`],
      ['POST', `${BASE}/reminders/${REMINDER_ID}/retry`],
    ];
    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
  });
});
