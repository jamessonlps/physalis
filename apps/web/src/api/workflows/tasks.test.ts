import { it, expect, describe } from 'vitest';
import { TaskOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { saveTaskChanges, rebaseOnOwnWrites } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';
const ANA = '00000000-0000-4000-8000-0000000000f3';
const TASK = '00000000-0000-4000-8000-000000000101';
const PARENT = '00000000-0000-4000-8000-000000000102';
const TAG_A = '00000000-0000-4000-8000-000000000a01';
const TAG_B = '00000000-0000-4000-8000-000000000a02';

const ACTORS = [
  { id: ME, kind: 'user', name: 'John Doe' },
  { id: ANA, kind: 'user', name: 'Ana' },
  { id: CODEX, kind: 'agent', name: 'Codex' },
] as const;

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Paint the living room',
    descriptionMd: 'Buy **paint**.',
    listId: LIST,
    parentTaskId: PARENT,
    statusId: TODO,
    taskType: 'task',
    priority: 'high',
    startDate: null,
    dueDate: '2026-12-01',
    assigneeActorId: CODEX,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ANA,
    updatedByActorId: CODEX,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

function entry(
  id: string,
  operation: string,
  revision: number | null,
  actor: (typeof ACTORS)[number],
  at: string,
  changes: unknown[],
  session: { id: string; name: string } | null = null,
) {
  return { id, operation, revision, createdAt: at, actor, session, changes, detail: null };
}

const A1 = '00000000-0000-4000-8000-000000000201';
const A2 = '00000000-0000-4000-8000-000000000202';
const A3 = '00000000-0000-4000-8000-000000000203';
const A4 = '00000000-0000-4000-8000-000000000204';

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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

describe('edit task with the expected revision', () => {

  it('saves with PATCH, the revision the edit started from and an Idempotency-Key, and returns the saved task', async () => {
    const { api, calls } = recordingClient(json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }));

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { priority: 'urgent' }, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'saved', task: { revision: 6, priority: 'urgent' } });
    expect(calls).toEqual([
      { method: 'PATCH', url: `/api/workspaces/${WS}/tasks/${TASK}`, body: { expectedRevision: 5, changes: { priority: 'urgent' } }, key: 'key-1' },
    ]);
  });

  it('an edit with nothing the API saves (an empty field map) requests nothing', async () => {
    const { api, calls } = recordingClient();

    expect(await saveTaskChanges(api, WS, { taskId: TASK, patch: { fields: {} }, expectedRevision: 5 }, ME)).toEqual({ kind: 'unchanged' });
    expect(await saveTaskChanges(api, WS, { taskId: TASK, patch: {}, expectedRevision: 5 }, ME)).toEqual({ kind: 'unchanged' });
    expect(calls).toEqual([]);
  });

  it('[web-api:split-patch] the central fields go through the PATCH with the revision, and the tags through their own route, only after the PATCH passes', async () => {
    const { api, calls } = recordingClient(
      json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }),
      json(200, { id: TASK, ref: 'TASK-7', tagIds: [TAG_B, TAG_A] }),
    );

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { priority: 'urgent', tagIds: [TAG_B, TAG_A] }, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'saved', task: { revision: 6 } });
    expect(calls).toEqual([
      { method: 'PATCH', url: `/api/workspaces/${WS}/tasks/${TASK}`, body: { expectedRevision: 5, changes: { priority: 'urgent' } }, key: 'key-1' },
      { method: 'PUT', url: `/api/workspaces/${WS}/tasks/${TASK}/tags`, body: { tagIds: [TAG_B, TAG_A] }, key: 'key-2' },
    ]);
  });

  it('[web-api:split-patch] only tags in the patch: no PATCH, it goes straight to the PUT, and the result brings no new revision', async () => {
    const { api, calls } = recordingClient(json(200, { id: TASK, ref: 'TASK-7', tagIds: [TAG_A] }));

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { tagIds: [TAG_A] }, expectedRevision: 5 }, ME);

    expect(outcome).toEqual({ kind: 'tags-saved' });
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([['PUT', `/api/workspaces/${WS}/tasks/${TASK}/tags`, { tagIds: [TAG_A] }]]);
  });

  it('[web-api:split-patch] emptying the tags (empty set) also goes to the PUT', async () => {
    const { api, calls } = recordingClient(json(200, { id: TASK, ref: 'TASK-7', tagIds: [] }));

    expect(await saveTaskChanges(api, WS, { taskId: TASK, patch: { tagIds: [] }, expectedRevision: 5 }, ME)).toEqual({ kind: 'tags-saved' });
    expect(calls.map((call) => call.body)).toEqual([{ tagIds: [] }]);
  });

  it('[web-api:split-patch] the revision conflict in the PATCH saves no tag and keeps the whole patch, tags included', async () => {
    const { api, calls } = recordingClient(
      apiError(409, 'conflict', { reason: 'revision' }),
      json(200, task({ revision: 7 })),
      json(200, { items: [], nextCursor: null }),
    );
    const patch = { title: 'Paint the living room blue', tagIds: [TAG_A] };

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'conflict', revision: 7 });
    expect(outcome.kind === 'conflict' ? outcome.pending : null).toBe(patch);
    expect(calls.map((call) => call.method)).toEqual(['PATCH', 'GET', 'GET']);
  });

  it('[web-api:split-patch] if the PUT fails after the PATCH saved, the saved revision comes back with the tags’ failure, and the other PATCH failures do not touch the tags', async () => {
    const { api, calls } = recordingClient(json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }), apiError(422, 'validation', { issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] }));

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { priority: 'urgent', tagIds: [TAG_A] }, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'tags-failed', task: { revision: 6 }, error: { kind: 'validation', traceId: TRACE } });
    expect(calls.map((call) => call.method)).toEqual(['PATCH', 'PUT']);
    const archived = recordingClient(apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }));
    expect(await saveTaskChanges(archived.api, WS, { taskId: TASK, patch: { title: 'x', tagIds: [TAG_A] }, expectedRevision: 5 }, ME)).toEqual({ kind: 'archived' });
    expect(archived.calls.map((call) => call.method)).toEqual(['PATCH']);
  });

  it('[web-api:split-patch] only tags on an archived task, or one that disappeared, gives its end; another failure rises to the caller', async () => {
    const archived = recordingClient(apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }));
    const gone = recordingClient(apiError(404, 'not_found', { resource: 'task' }));
    const down = recordingClient(apiError(422, 'validation', { issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] }));
    const request = { taskId: TASK, patch: { tagIds: [TAG_A] }, expectedRevision: 5 };

    expect(await saveTaskChanges(archived.api, WS, request, ME)).toEqual({ kind: 'archived' });
    expect(await saveTaskChanges(gone.api, WS, request, ME)).toEqual({ kind: 'not-found' });
    expect(await rejectionOf(saveTaskChanges(down.api, WS, request, ME))).toMatchObject({ kind: 'validation' });
  });

  it('[web:revision-conflict] the revision 409 becomes the conflict with the current revision and who changed what, without writing over it and without discarding the pending edit', async () => {
    const pending = { title: 'Paint the living room blue', descriptionMd: 'Two coats.' };
    const { api, calls } = recordingClient(
      apiError(409, 'conflict', { reason: 'revision' }),
      json(200, task({ revision: 7, priority: 'urgent' })),
      json(200, {
        items: [
          entry(A1, 'create_task', 1, ACTORS[1], '2026-11-01T10:00:00.000Z', []),
          entry(A2, 'update_task', 5, ACTORS[0], '2026-11-08T14:00:00.000Z', [{ field: 'dueDate', from: null, to: '2026-12-01' }]),
          entry(A3, 'update_task', 6, ACTORS[1], '2026-11-09T09:00:00.000Z', [{ field: 'priority', from: 'high', to: 'normal' }]),
          entry(A4, 'update_task', 7, ACTORS[2], '2026-11-09T09:30:00.000Z', [
            { field: 'priority', from: 'normal', to: 'urgent' },
            { field: 'statusId', from: TODO, to: DOING },
          ]),
        ],
        nextCursor: null,
      }),
    );

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: pending, expectedRevision: 5 }, ME);

    expect(outcome).toEqual({
      kind: 'conflict',
      revision: 7,
      pending: { title: 'Paint the living room blue', descriptionMd: 'Two coats.' },
      conflict: {
        actor: { id: CODEX, name: 'Codex', kind: 'agent' },
        at: '2026-11-09T09:30:00.000Z',
        theirChanges: ['priority', 'status'],
        yourChanges: ['title', 'description'],
      },
    });
    expect(outcome.kind === 'conflict' ? outcome.pending : null).toBe(pending);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['PATCH', `/api/workspaces/${WS}/tasks/${TASK}`],
      ['GET', `/api/workspaces/${WS}/tasks/${TASK}`],
      ['GET', `/api/workspaces/${WS}/tasks/${TASK}/activity?limit=100`],
    ]);
  });

  it('[web:revision-conflict] applying over it is a new request, with the current revision the conflict brought and another key', async () => {
    const { api, calls } = recordingClient(
      apiError(409, 'conflict', { reason: 'revision' }),
      json(200, task({ revision: 7 })),
      json(200, { items: [], nextCursor: null }),
      json(200, { ...task({ revision: 8, title: 'Paint the living room blue' }), spawnedRef: null }),
    );
    const patch = { title: 'Paint the living room blue' };

    const first = await saveTaskChanges(api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME);
    const revision = first.kind === 'conflict' ? first.revision : 0;
    const second = await saveTaskChanges(api, WS, { taskId: TASK, patch, expectedRevision: revision }, ME);

    expect(second).toMatchObject({ kind: 'saved', task: { revision: 8 } });
    const patches = calls.filter((call) => call.method === 'PATCH');
    expect(patches.map((call) => [call.body, call.key])).toEqual([
      [{ expectedRevision: 5, changes: patch }, 'key-1'],
      [{ expectedRevision: 7, changes: patch }, 'key-2'],
    ]);
  });

  it('editing the task that an undo just archived (422 task_archived) is not a revision conflict: it is the archived task', async () => {
    const { api, calls } = recordingClient(apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }));

    expect(await saveTaskChanges(api, WS, { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 }, ME)).toEqual({ kind: 'archived' });
    expect(calls).toHaveLength(1);
  });

  it('in the conflict, the re-read task that disappeared or was archived becomes not found or archived, without assembling a conflict', async () => {
    const gone = recordingClient(apiError(409, 'conflict', { reason: 'revision' }), apiError(404, 'not_found', { resource: 'task' }));
    const archived = recordingClient(apiError(409, 'conflict', { reason: 'revision' }), json(200, task({ archivedAt: '2026-11-09T10:00:00.000Z' })));

    expect(await saveTaskChanges(gone.api, WS, { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 }, ME)).toEqual({ kind: 'not-found' });
    expect(await saveTaskChanges(archived.api, WS, { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 }, ME)).toEqual({ kind: 'archived' });
    expect(archived.calls).toHaveLength(2);
  });

  it('404 is the task that does not exist; other 422s, other 409s and network failures stay as errors for the caller', async () => {
    const { api } = recordingClient(
      apiError(404, 'not_found', { resource: 'task' }),
      apiError(422, 'validation', { issues: [{ path: ['changes', 'title'], code: 'too_small' }] }),
      apiError(409, 'conflict', { reason: 'idempotency' }),
    );
    const request = { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 };

    expect(await saveTaskChanges(api, WS, request, ME)).toEqual({ kind: 'not-found' });
    expect(await rejectionOf(saveTaskChanges(api, WS, request, ME))).toMatchObject({ kind: 'validation', traceId: TRACE });
    expect(await rejectionOf(saveTaskChanges(api, WS, request, ME))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });

    const offline = createApiClient({ maxWriteAttempts: 1, fetch: () => Promise.reject(new TypeError('offline')) });
    const error = await rejectionOf(saveTaskChanges(offline, WS, request, ME));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'unavailable' });

    const broken = createApiClient({ fetch: () => Promise.resolve(new Response('{}', { status: 200 })) });
    expect(await rejectionOf(saveTaskChanges(broken, WS, request, ME))).toMatchObject({ kind: 'invalid-response' });
  });

  it('an error that is not from the API also goes to the caller', async () => {
    const failing = { read: () => Promise.reject(new Error('it broke')), write: () => Promise.reject(new Error('it broke')) };

    expect(await rejectionOf(saveTaskChanges(failing, WS, { taskId: TASK, patch: { title: 'x' }, expectedRevision: 5 }, ME))).toEqual(new Error('it broke'));
  });

  it('[web:revision-conflict] a write of yours in the middle does not become a conflict: the expected revision advances through your saved writes, and only another’s diverges', () => {
    expect(rebaseOnOwnWrites(3, [{ from: 3, to: 4 }, { from: 4, to: 5 }])).toBe(5);
    expect(rebaseOnOwnWrites(3, [{ from: 4, to: 5 }])).toBe(3);
    expect(rebaseOnOwnWrites(6, [])).toBe(6);
  });
});
