import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { deleteReminder, fromReminderTrigger } from '../endpoints/reminders';
import { reminderRefusalText, reminderAddFailureOf } from '../presenters/reminders';
import { queryKeys, keysAffectedByTaskWrite, keysAffectedByReminderWrite } from '../query-keys/index';
import { fetchReminders, createReminder, retryReminder } from './reminders';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const TASK = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000c01';
const R2 = '00000000-0000-4000-8000-000000000c02';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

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

const apiReminder = (overrides: Record<string, unknown> = {}) => ({
  id: R1,
  taskId: TASK,
  trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' },
  fireAt: '2026-11-19T12:00:00.000Z',
  state: 'scheduled',
  sentAt: null,
  errorCode: null,
  ...overrides,
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

const refusal = (code: string, path: (string | number)[]) =>
  json(422, { error: { code: 'validation', message: 'Invalid request.', traceId: TRACE, details: { issues: [{ path, code }] } } });

describe('[web-api:reminders] reminders client', () => {
  it('[web-api:reminders] reads the task’s reminders by ref and converts each one to the interface type', async () => {
    const { api, calls } = recordingClient(json(200, { items: [apiReminder(), apiReminder({ id: R2, trigger: { kind: 'at', at: '2026-11-20T12:30:00.000Z' }, fireAt: '2026-11-20T12:30:00.000Z' })] }));

    const reminders = await fetchReminders(api, WS, 'TASK-7');

    expect(calls.map((call) => [call.method, call.url])).toEqual([['GET', `/api/workspaces/${WS}/tasks/TASK-7/reminders`]]);
    expect(reminders).toEqual([
      { id: R1, trigger: { kind: 'before-due', daysBefore: 1, time: '09:00' }, fireAt: '2026-11-19T12:00:00.000Z', state: 'scheduled', sentAt: null, error: null },
      { id: R2, trigger: { kind: 'at', at: '2026-11-20T12:30:00.000Z' }, fireAt: '2026-11-20T12:30:00.000Z', state: 'scheduled', sentAt: null, error: null },
    ]);
  });

  it('[web-api:reminders] scheduling, removing and retrying build the request with the method, the path, the body and the Idempotency-Key', async () => {
    const { api, calls } = recordingClient(
      json(201, apiReminder()),
      json(201, apiReminder({ id: R2, trigger: { kind: 'at', at: '2026-11-20T12:30:00.000Z' } })),
      json(200, { id: R1 }),
      json(200, apiReminder({ id: R2, fireAt: '2026-11-15T13:00:00.000Z' })),
    );

    const created = await createReminder(api, WS, 'TASK-7', { kind: 'before-due', daysBefore: 1, time: '09:00' });
    const at = await createReminder(api, WS, 'TASK-7', { kind: 'at', at: '2026-11-20T12:30:00.000Z' });
    await deleteReminder(api, WS, R1);
    const retried = await retryReminder(api, WS, R2);

    expect(created.trigger).toEqual({ kind: 'before-due', daysBefore: 1, time: '09:00' });
    expect(at.trigger).toEqual({ kind: 'at', at: '2026-11-20T12:30:00.000Z' });
    expect(retried).toMatchObject({ id: R2, state: 'scheduled', fireAt: '2026-11-15T13:00:00.000Z' });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/tasks/TASK-7/reminders`, body: { kind: 'before_due', daysBefore: 1, time: '09:00' }, key: 'key-1' },
      { method: 'POST', url: `/api/workspaces/${WS}/tasks/TASK-7/reminders`, body: { kind: 'at', at: '2026-11-20T12:30:00.000Z' }, key: 'key-2' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/reminders/${R1}`, body: undefined, key: 'key-3' },
      { method: 'POST', url: `/api/workspaces/${WS}/reminders/${R2}/retry`, body: undefined, key: 'key-4' },
    ]);
    expect(fromReminderTrigger({ kind: 'before-due', daysBefore: 0, time: '18:00' })).toEqual({ kind: 'before_due', daysBefore: 0, time: '18:00' });
  });

  it('[web-api:reminders] the scheduling refusal becomes the interface sentence; another error does not become a sentence', async () => {
    const { api } = recordingClient(
      refusal('in_the_past', ['trigger', 'at']),
      refusal('due_date_required', ['trigger']),
      refusal('task_archived', ['taskId']),
      json(404, { error: { code: 'not_found', message: 'Not found.', traceId: TRACE, details: { resource: 'task' } } }),
      refusal('too_small', ['trigger', 'daysBefore']),
    );
    const trigger = { kind: 'at', at: '2026-11-20T12:30:00.000Z' } as const;

    const past = await rejectionOf(createReminder(api, WS, 'TASK-7', trigger));
    const noDue = await rejectionOf(createReminder(api, WS, 'TASK-7', { kind: 'before-due', daysBefore: 1, time: '09:00' }));
    const archived = await rejectionOf(createReminder(api, WS, 'TASK-7', trigger));
    const missing = await rejectionOf(createReminder(api, WS, 'TASK-7', trigger));
    const otherIssue = await rejectionOf(createReminder(api, WS, 'TASK-7', trigger));

    expect(reminderRefusalText(otherIssue)).toBeNull();
    expect(reminderRefusalText(past)).toBe('That time has passed. Pick a moment in the future.');
    expect(reminderRefusalText(noDue)).toBe('Set the task due date to be reminded before it.');
    expect(reminderRefusalText(archived)).toBe('The task was archived. Restore it to schedule reminders.');
    expect(reminderRefusalText(missing)).toBeNull();
    expect(reminderRefusalText(new Error('any'))).toBeNull();
  });

  it('[web-api:reminders-write] the refusal becomes refused with the sentence (including an archived task); not-found and another failure become the write result with the traceId', async () => {
    const { api } = recordingClient(
      refusal('in_the_past', ['trigger', 'at']),
      refusal('due_date_required', ['trigger']),
      refusal('task_archived', ['taskId']),
      json(404, { error: { code: 'not_found', message: 'Not found.', traceId: TRACE, details: { resource: 'task' } } }),
      json(403, { error: { code: 'forbidden', message: 'No permission.', traceId: TRACE } }),
    );
    const trigger = { kind: 'at', at: '2026-11-20T12:30:00.000Z' } as const;
    const failures = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      failures.push(reminderAddFailureOf(await rejectionOf(createReminder(api, WS, 'TASK-7', trigger))));
    }

    expect(failures).toEqual([
      { ok: false, reason: 'refused', message: 'That time has passed. Pick a moment in the future.' },
      { ok: false, reason: 'refused', message: 'Set the task due date to be reminded before it.' },
      { ok: false, reason: 'refused', message: 'The task was archived. Restore it to schedule reminders.' },
      { ok: false, reason: 'not-found' },
      { ok: false, reason: 'failed', traceId: TRACE },
    ]);
    expect(reminderAddFailureOf(new Error('no network'))).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:reminders] the response outside the contract does not reach the screens', async () => {
    const { api } = recordingClient(json(200, { items: [apiReminder({ errorCode: 'connection reset' })] }));

    const error = await rejectionOf(fetchReminders(api, WS, 'TASK-7'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:reminders] the reminders key sits under the task (every task write invalidates it) and the reminder write rereads the reminders and the history', () => {
    expect(queryKeys.reminders(WS, 'TASK-7')).toEqual(['workspace', WS, 'task', 'TASK-7', 'reminders']);
    expect(queryKeys.reminders(WS, 'TASK-7').slice(0, 4)).toEqual(queryKeys.task(WS, 'TASK-7'));
    expect(queryKeys.reminders(WS, 'TASK-7').slice(0, 3)).toEqual(queryKeys.tasks(WS));
    expect(keysAffectedByTaskWrite(WS)).toContainEqual(queryKeys.tasks(WS));
    expect(queryKeys.reminders(WS, 'TASK-7')).not.toEqual(queryKeys.reminders(OTHER_WS, 'TASK-7'));
    expect(keysAffectedByReminderWrite(WS, 'TASK-7')).toEqual([queryKeys.reminders(WS, 'TASK-7'), queryKeys.activity(WS, 'TASK-7')]);
  });
});
