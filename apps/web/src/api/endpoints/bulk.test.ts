import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { toBulkBody, bulkUpdate, undoBulk, type BulkUndoStep } from './bulk';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATUS = id(20);
const ACTOR = id(30);
const TAG_A = id(40);
const TAG_B = id(41);
const FIELD = id(50);

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: unknown;
}

function scripted(...responses: Response[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const body = init?.body;
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof body === 'string' ? JSON.parse(body) : undefined,
      });
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'server SECRET', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);
const items = (count: number, from = 1) => Array.from({ length: count }, (_, index) => ({ id: id(1000 + from + index), revision: 1 }));
const changedOf = (list: { id: string; revision: number }[]) => ({
  changed: list.map((item, index) => ({ id: item.id, ref: `TASK-${String(index + 1)}`, revision: item.revision + 1, spawnedRef: null })),
  skipped: [],
  unchanged: [],
});

describe('[web-api:batch] the batch on the API', () => {
  it('[web-api:batch] the body carries each core field under the update_task rules, null dates, tags without repetition and the fields', () => {
    const tasks = [{ id: id(1), revision: 3 }];

    expect(
      toBulkBody(tasks, {
        patch: { statusId: STATUS, priority: 'none', type: 'bug', startDate: null, dueDate: '2026-12-01', estimateMinutes: null, assigneeId: ACTOR, fields: { [FIELD]: '' } },
        addTagIds: [TAG_A, TAG_A],
        removeTagIds: [TAG_B],
      }),
    ).toEqual({
      tasks: [{ taskId: id(1), expectedRevision: 3 }],
      changes: {
        statusId: STATUS,
        priority: null,
        taskType: 'bug',
        startDate: null,
        dueDate: '2026-12-01',
        estimateMinutes: null,
        assigneeActorId: ACTOR,
        addTagIds: [TAG_A],
        removeTagIds: [TAG_B],
        fields: [{ fieldId: FIELD, value: null }],
      },
    });
    expect(toBulkBody(tasks, { patch: { priority: 'high' } })).toEqual({ tasks: [{ taskId: id(1), expectedRevision: 3 }], changes: { priority: 'high' } });
  });

  it('[web-api:batch] a patch with title, description, the tag set or recurrence, or too many tags, is not sent: it fails without calling the API', async () => {
    const tasks = [{ id: id(1), revision: 1 }];
    for (const patch of [{ title: 'New' }, { descriptionMd: 'x' }, { tagIds: [TAG_A] }, { recurrence: null }]) expect(toBulkBody(tasks, { patch })).toBeNull();
    expect(toBulkBody(tasks, { patch: {}, addTagIds: Array.from({ length: 51 }, (_, index) => id(500 + index)) })).toBeNull();

    const { api, seen } = scripted();
    expect(await bulkUpdate(api, WS, tasks, { patch: { title: 'New' } })).toEqual({ changed: 0, skipped: [], undo: [], spawned: [], failure: { traceId: null } });
    expect(seen).toEqual([]);
  });

  it('[web-api:batch] sends in blocks of 100, in sequence, each one with its own key; the validated response becomes the count, the refusals, the undo steps and the occurrences', async () => {
    const first = items(100);
    const second = items(30, 101);
    const { api, seen } = scripted(
      json(changedOf(first)),
      json({
        changed: [{ id: second[0]?.id, ref: 'TASK-101', revision: 2, spawnedRef: 'TASK-900' }],
        skipped: [
          { id: second[1]?.id, ref: 'TASK-102', reason: 'conflict' },
          { id: second[2]?.id, ref: null, reason: 'not_found' },
          { id: second[3]?.id, ref: 'TASK-104', reason: 'archived' },
          { id: second[4]?.id, ref: 'TASK-105', reason: 'start_after_due' },
        ],
        unchanged: [second[5]?.id],
      }),
    );

    const result = await bulkUpdate(api, WS, [...first, ...second], { patch: { priority: 'urgent' } });

    expect(seen.map((call) => [call.method, call.url])).toEqual([
      ['POST', `/api/workspaces/${WS}/tasks/bulk`],
      ['POST', `/api/workspaces/${WS}/tasks/bulk`],
    ]);
    expect(seen.map((call) => call.body)).toEqual([
      { tasks: first.map((item) => ({ taskId: item.id, expectedRevision: 1 })), changes: { priority: 'urgent' } },
      { tasks: second.map((item) => ({ taskId: item.id, expectedRevision: 1 })), changes: { priority: 'urgent' } },
    ]);
    expect(new Set(seen.map((call) => call.key)).size).toBe(2);
    expect(result.changed).toBe(101);
    expect(result.spawned).toEqual(['TASK-900']);
    expect(result.failure).toBeNull();
    expect(result.undo.at(-1)).toEqual({ taskId: second[0]?.id, afterRevision: 2, core: {} });
    expect(result.skipped).toEqual([
      { ref: 'TASK-102', reason: 'conflict' },
      { ref: second[2]?.id, reason: 'not-found' },
      { ref: 'TASK-104', reason: 'not-found' },
      { ref: 'TASK-105', reason: 'start-after-due' },
    ]);
  });

  it('[web-api:batch] a 404 of a block turns its tasks into not-found and goes on; another error stops the next blocks and becomes failure with the traceId, without server text', async () => {
    const first = items(100);
    const second = items(100, 101);
    const third = items(5, 201);
    const missing = scripted(apiError(404, 'not_found', { resource: 'task' }), json(changedOf(second)), apiError(422, 'validation', { issues: [{ path: ['tasks'], code: 'tasks_in_different_lists' }] }));

    const result = await bulkUpdate(missing.api, WS, [...first, ...second, ...third], { patch: { priority: 'high' } });

    expect(result.skipped).toHaveLength(100);
    expect(result.skipped[0]).toEqual({ ref: first[0]?.id, reason: 'not-found' });
    expect(result.changed).toBe(100);
    expect(result.undo).toHaveLength(100);
    expect(result.failure).toEqual({ traceId: TRACE });
    expect(JSON.stringify(result)).not.toContain('SECRET');

    const stopped = scripted(apiError(409, 'conflict', { reason: 'idempotency' }));
    expect(await bulkUpdate(stopped.api, WS, [...first, ...third], { patch: { priority: 'high' } })).toEqual({ changed: 0, skipped: [], undo: [], spawned: [], failure: { traceId: TRACE } });
    expect(stopped.seen).toHaveLength(1);

    const offContract = scripted(json({ changed: 'nope' }));
    expect((await bulkUpdate(offContract.api, WS, third, { patch: { priority: 'high' } })).failure).not.toBeNull();
    const network = scripted();
    expect((await bulkUpdate(network.api, WS, third, { patch: { priority: 'high' } })).failure).toEqual({ traceId: null });
  });
});

describe('[web-api:batch-undo] the batch undo on the API', () => {
  const steps = (count: number, from = 1): BulkUndoStep[] => items(count, from).map((item) => ({ taskId: item.id, afterRevision: 2, core: {} }));

  it('[web-api:batch-undo] the steps go as id and revision pairs, in blocks of 100; restored, kept and the kept occurrences are counted', async () => {
    const first = steps(100);
    const second = steps(2, 101);
    const { api, seen } = scripted(
      json({ items: first.map((step) => ({ id: step.taskId, ref: 'TASK-1', effect: 'restored', reason: null, keptOccurrence: null })) }),
      json({
        items: [
          { id: second[0]?.taskId, ref: 'TASK-2', effect: 'restored', reason: null, keptOccurrence: 'TASK-9' },
          { id: second[1]?.taskId, ref: 'TASK-3', effect: 'kept', reason: 'changed_after_bulk', keptOccurrence: 'TASK-10' },
        ],
      }),
    );

    const result = await undoBulk(api, WS, [...first, ...second]);

    expect(result).toEqual({ restored: 101, kept: 1, occurrences: 2, failure: null });
    expect(seen.map((call) => call.url)).toEqual([`/api/workspaces/${WS}/tasks/bulk/undo`, `/api/workspaces/${WS}/tasks/bulk/undo`]);
    expect(seen[1]?.body).toEqual({ steps: second.map((step) => ({ taskId: step.taskId, revision: 2 })) });
  });

  it('[web-api:batch-undo] a 404 of a block counts its tasks as kept; another error stops and becomes failure', async () => {
    const missing = scripted(apiError(404, 'not_found', { resource: 'task' }), apiError(500, 'internal'));
    expect(await undoBulk(missing.api, WS, [...steps(100), ...steps(1, 101), ...steps(100, 200)])).toEqual({
      restored: 0,
      kept: 100,
      occurrences: 0,
      failure: { traceId: TRACE },
    });
  });
});
