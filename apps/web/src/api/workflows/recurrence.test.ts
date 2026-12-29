import { it, expect, describe } from 'vitest';
import type { Recurrence } from '@physalis/ui';
import { TaskOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { contentFailurePhrase } from '../presenters/tasks';
import { keysAffectedByTaskWrite, queryKeys } from '../query-keys/index';
import { keysAffectedBySpawnedOccurrence } from '../query-keys/recurrence';
import { fetchTaskRecurrence, setTaskRecurrence } from './recurrence';
import { saveTaskChanges, isRecurrenceOnly } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const TAG_A = '00000000-0000-4000-8000-000000000a01';
const FIELD = '00000000-0000-4000-8000-000000000b01';

const TASK_URL = `/api/workspaces/${WS}/tasks/${TASK}`;
const RECURRENCE_URL = `${TASK_URL}/recurrence`;

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Pay the electricity bill',
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: DOING,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: '2026-11-20',
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ME,
    updatedByActorId: ME,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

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

function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
}

const WEEKLY: Recurrence = { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' };
const API_WEEKLY = { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' };
const recurrenceReply = (recurrence: unknown) => json(200, { taskId: TASK, recurrence });

describe('[web-api:recurrence] the repeat rule in the API', () => {

  it('[web-api:recurrence] reads the rule by ref and writes by id with PUT and Idempotency-Key; null stops repeating', async () => {
    const { api, calls } = recordingClient(recurrenceReply(API_WEEKLY), recurrenceReply({ rule: { kind: 'every_n_days', interval: 2 }, from: 'closed' }), recurrenceReply(null));

    expect(await fetchTaskRecurrence(api, WS, 'TASK-7')).toEqual(WEEKLY);
    expect(await setTaskRecurrence(api, WS, TASK, { rule: { kind: 'every-n-days', interval: 2 }, from: 'closed' })).toEqual({
      rule: { kind: 'every-n-days', interval: 2 },
      from: 'closed',
    });
    expect(await setTaskRecurrence(api, WS, TASK, null)).toBeNull();
    expect(calls).toEqual([
      { method: 'GET', url: `/api/workspaces/${WS}/tasks/TASK-7/recurrence`, body: undefined, key: null },
      { method: 'PUT', url: RECURRENCE_URL, body: { recurrence: { rule: { kind: 'every_n_days', interval: 2 }, from: 'closed' } }, key: 'key-1' },
      { method: 'PUT', url: RECURRENCE_URL, body: { recurrence: null }, key: 'key-2' },
    ]);
  });

  it('[web-api:recurrence] a response outside the contract (with the anchor, which does not come out of the API) is refused', async () => {
    const { api } = recordingClient(recurrenceReply({ ...API_WEEKLY, anchorDay: 3 }));
    await expect(fetchTaskRecurrence(api, WS, TASK)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});

describe('[web-api:save-recurrence] saving the edit with the rule', () => {
  const patched = (overrides: Record<string, unknown> = {}) => json(200, { ...task({ revision: 6, ...overrides }), spawnedRef: null });

  it('[web-api:save-recurrence] mixed patch: the PATCH with revision first, then tags, fields and the rule, each with its own key', async () => {
    const { api, calls } = recordingClient(
      patched({ title: 'New' }),
      json(200, { id: TASK, ref: 'TASK-7', tagIds: [TAG_A] }),
      json(200, { taskId: TASK, fields: { [FIELD]: 'x' } }),
      recurrenceReply(API_WEEKLY),
    );

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { title: 'New', tagIds: [TAG_A], fields: { [FIELD]: 'x' }, recurrence: WEEKLY }, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'saved', task: { revision: 6 }, spawnedRef: null });
    expect(calls.map((call) => [call.method, call.url, call.key])).toEqual([
      ['PATCH', TASK_URL, 'key-1'],
      ['PUT', `${TASK_URL}/tags`, 'key-2'],
      ['PATCH', `${TASK_URL}/fields`, 'key-3'],
      ['PUT', RECURRENCE_URL, 'key-4'],
    ]);
    expect(calls[3]?.body).toEqual({ recurrence: API_WEEKLY });
  });

  it('[web-api:save-recurrence] only the rule in the patch: no PATCH, straight to the route, with no new revision', async () => {
    const { api, calls } = recordingClient(recurrenceReply(null));

    expect(await saveTaskChanges(api, WS, { taskId: TASK, patch: { recurrence: null }, expectedRevision: 5 }, ME)).toEqual({ kind: 'content-saved' });
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([['PUT', RECURRENCE_URL, { recurrence: null }]]);
    expect(isRecurrenceOnly({ recurrence: null })).toBe(true);
    expect(isRecurrenceOnly({ recurrence: WEEKLY, title: 'x' })).toBe(false);
    expect(isRecurrenceOnly({ recurrence: WEEKLY, tagIds: [] })).toBe(false);
    expect(isRecurrenceOnly({ title: 'x' })).toBe(false);
  });

  it('[web-api:save-recurrence] the rule’s failure after the PATCH comes back with the saved revision and the part; the tags’ failure does not prevent the rule', async () => {
    const recurrenceDown = recordingClient(patched(), apiError(422, 'validation', { issues: [{ path: ['recurrence', 'rule', 'interval'], code: 'too_big' }] }));
    const outcome = await saveTaskChanges(recurrenceDown.api, WS, { taskId: TASK, patch: { title: 'New', recurrence: WEEKLY }, expectedRevision: 5 }, ME);
    expect(outcome).toMatchObject({ kind: 'recurrence-failed', task: { revision: 6 }, error: { kind: 'validation', traceId: TRACE } });

    const tagsDown = recordingClient(patched(), apiError(422, 'validation', { issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] }), recurrenceReply(API_WEEKLY));
    const both = await saveTaskChanges(tagsDown.api, WS, { taskId: TASK, patch: { title: 'New', tagIds: [TAG_A], recurrence: WEEKLY }, expectedRevision: 5 }, ME);
    expect(both).toMatchObject({ kind: 'tags-failed', task: { revision: 6 } });
    expect(tagsDown.calls.map((call) => call.url)).toEqual([TASK_URL, `${TASK_URL}/tags`, RECURRENCE_URL]);

    const onlyRule = recordingClient(apiError(500, 'internal'));
    expect(await saveTaskChanges(onlyRule.api, WS, { taskId: TASK, patch: { recurrence: WEEKLY }, expectedRevision: 5 }, ME)).toMatchObject({
      kind: 'recurrence-failed',
      task: null,
    });
    expect(contentFailurePhrase('recurrence', 'TASK-1', 6)).toEqual({
      title: "The recurrence for TASK-1 wasn't saved",
      description: 'The other fields were saved. Try again.',
    });
    expect(contentFailurePhrase('recurrence', 'TASK-1', undefined).description).toBe('Nothing was saved. Try again.');
  });

  it('[web-api:save-recurrence] only the rule on an archived task, or one that disappeared, gives its end', async () => {
    const archived = recordingClient(apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }));
    const gone = recordingClient(apiError(404, 'not_found', { resource: 'task' }));
    const request = { taskId: TASK, patch: { recurrence: WEEKLY }, expectedRevision: 5 };

    expect(await saveTaskChanges(archived.api, WS, request, ME)).toEqual({ kind: 'archived' });
    expect(await saveTaskChanges(gone.api, WS, request, ME)).toEqual({ kind: 'not-found' });
  });

  it('[web-api:save-recurrence] the revision conflict does not save the rule and keeps the whole patch, the rule included', async () => {
    const { api, calls } = recordingClient(apiError(409, 'conflict', { reason: 'revision' }), json(200, task({ revision: 7 })), json(200, { items: [], nextCursor: null }));
    const patch = { title: 'Pay the water bill', recurrence: WEEKLY };

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'conflict', revision: 7 });
    expect(outcome.kind === 'conflict' ? outcome.pending : null).toBe(patch);
    expect(calls.map((call) => call.method)).toEqual(['PATCH', 'GET', 'GET']);
  });
});

describe('[web-api:occurrence-on-close] the PATCH that closes a recurring task', () => {
  it('[web-api:occurrence-on-close] the PATCH’s spawnedRef comes back in saved; without it, null', async () => {
    const closing = recordingClient(json(200, { ...task({ revision: 6, statusId: DONE }), spawnedRef: 'TASK-9' }));
    const plain = recordingClient(json(200, { ...task({ revision: 6 }), spawnedRef: null }));

    const closed = await saveTaskChanges(closing.api, WS, { taskId: TASK, patch: { statusId: DONE }, expectedRevision: 5 }, ME);
    const renamed = await saveTaskChanges(plain.api, WS, { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 }, ME);

    expect(closed).toMatchObject({ kind: 'saved', task: { revision: 6, statusId: DONE }, spawnedRef: 'TASK-9' });
    expect(closed.kind === 'saved' ? Object.keys(closed.task) : []).not.toContain('spawnedRef');
    expect(renamed).toMatchObject({ kind: 'saved', spawnedRef: null });
  });

  it('[web-api:occurrence-on-close] the PATCH response without spawnedRef is outside the contract', async () => {
    const { api } = recordingClient(json(200, task({ revision: 6 })));
    await expect(saveTaskChanges(api, WS, { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 }, ME)).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:occurrence-on-close] the new occurrence rereads the same as a task creation', () => {
    expect(keysAffectedBySpawnedOccurrence(WS)).toEqual(keysAffectedByTaskWrite(WS));
    for (const key of [queryKeys.lists(WS), queryKeys.myWorkAll(WS), queryKeys.searches(WS), queryKeys.hierarchy(WS)]) {
      expect(keysAffectedBySpawnedOccurrence(WS)).toContainEqual(key);
    }
  });
});
