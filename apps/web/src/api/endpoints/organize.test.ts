import { it, expect, describe } from 'vitest';
import { TaskOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { toMoveBody, moveTasks, undoMove, setParent, setParentByRef, type ParentChange } from './organize';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SOURCE = id(10);
const DESTINATION = id(11);
const TODO = id(20);
const DOING = id(21);
const DEST_TODO = id(30);
const DEST_REVIEW = id(31);
const DEST_DOING = id(32);

function task(n: number, overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: id(100 + n),
    workspaceId: WS,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    descriptionMd: '',
    listId: SOURCE,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: n,
    authorActorId: id(2),
    updatedByActorId: id(2),
    createdAt: '2026-11-06T12:00:00.000Z',
    updatedAt: '2026-11-06T12:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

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
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);
const invalid = (code: string) => apiError(422, 'validation', { issues: [{ path: ['parentTaskId'], code }] });

describe('[web-api:organize] move', () => {
  it('[web-api:organize] the body carries the tasks with the revision, the destination and the map as a list of swaps; without a map, the field is left out', () => {
    const items = [{ taskId: id(101), expectedRevision: 3 }];

    expect(toMoveBody(items, { toListId: DESTINATION, statusMap: { [TODO]: DEST_TODO, [DOING]: DEST_REVIEW } })).toEqual({
      tasks: items,
      toListId: DESTINATION,
      statusMap: [
        { fromStatusId: TODO, toStatusId: DEST_TODO },
        { fromStatusId: DOING, toStatusId: DEST_REVIEW },
      ],
    });
    expect(toMoveBody(items, { toListId: DESTINATION })).toEqual({ tasks: items, toListId: DESTINATION });
  });

  it('[web-api:organize] move is a POST with Idempotency-Key; the validated response becomes the count and the undo steps', async () => {
    const { api, seen } = scripted(
      json({
        toListId: DESTINATION,
        moved: [
          { id: id(101), ref: 'TASK-1', statusId: DEST_TODO, parentTaskId: null, revision: 2 },
          { id: id(102), ref: 'TASK-2', statusId: DEST_DOING, parentTaskId: id(101), revision: 5 },
        ],
      }),
    );

    const result = await moveTasks(api, WS, [{ taskId: id(101), expectedRevision: 1 }], { toListId: DESTINATION, statusMap: { [TODO]: DEST_TODO } });

    expect(result).toEqual({
      ok: true,
      moved: 2,
      undo: [
        { taskId: id(101), revision: 2 },
        { taskId: id(102), revision: 5 },
      ],
    });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/tasks/move`, method: 'POST' });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.body).toEqual({ tasks: [{ taskId: id(101), expectedRevision: 1 }], toListId: DESTINATION, statusMap: [{ fromStatusId: TODO, toStatusId: DEST_TODO }] });
  });

  it('[web-api:organize] the refusals become the mock reasons; unknown 422, another 409 and a response outside the contract become failed with the traceId', async () => {
    const reasonOf = async (response: Response) => moveTasks(scripted(response).api, WS, [{ taskId: id(101), expectedRevision: 1 }], { toListId: DESTINATION });

    expect(await reasonOf(apiError(404, 'not_found', { resource: 'list' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await reasonOf(apiError(422, 'validation', { issues: [{ path: ['toListId'], code: 'same_list' }] }))).toEqual({ ok: false, reason: 'same-list' });
    expect(await reasonOf(apiError(422, 'validation', { issues: [{ path: ['statusMap'], code: 'status_mapping' }] }))).toEqual({ ok: false, reason: 'mapping' });
    expect(await reasonOf(apiError(422, 'validation', { issues: [{ path: ['statusMap', 0, 'toStatusId'], code: 'status_outside_list' }] }))).toEqual({
      ok: false,
      reason: 'mapping',
    });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'revision' }))).toEqual({ ok: false, reason: 'conflict' });
    expect(await reasonOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await reasonOf(apiError(422, 'validation', { issues: [{ path: ['tasks', 1, 'taskId'], code: 'duplicate_task' }] }))).toEqual({
      ok: false,
      reason: 'failed',
      traceId: TRACE,
    });
    expect(await reasonOf(json({ moved: 'no' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await reasonOf(apiError(404, 'not_found', { resource: 'task' }))).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web-api:organize] a failure that does not come from the API becomes failed without traceId', async () => {
    const api = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };

    expect(await moveTasks(api, WS, [{ taskId: id(101), expectedRevision: 1 }], { toListId: DESTINATION })).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});

describe('[web-api:organize] undo the move', () => {
  it('[web-api:organize] the undo sends the id and revision pairs and returns the ones that came back and the ones that stayed, per task', async () => {
    const { api, seen } = scripted(
      json({
        items: [
          { id: id(101), ref: 'TASK-1', effect: 'restored', reason: null },
          { id: id(102), ref: 'TASK-2', effect: 'kept', reason: 'changed_after_move' },
          { id: id(103), ref: 'TASK-3', effect: 'restored', reason: null },
        ],
      }),
    );

    const result = await undoMove(api, WS, [
      { taskId: id(101), revision: 2 },
      { taskId: id(102), revision: 3 },
    ]);

    expect(result).toEqual({ ok: true, restored: [id(101), id(103)], kept: [id(102)] });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/tasks/move/undo`, method: 'POST' });
    expect(seen[0]?.key).not.toBeNull();
    expect(seen[0]?.body).toEqual({ moves: [{ taskId: id(101), revision: 2 }, { taskId: id(102), revision: 3 }] });
  });

  it('[web-api:organize] a task that disappeared gives not-found; another failure, failed with the traceId', async () => {
    expect(await undoMove(scripted(apiError(404, 'not_found', { resource: 'task' })).api, WS, [{ taskId: id(101), revision: 2 }])).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await undoMove(scripted(apiError(500, 'internal')).api, WS, [{ taskId: id(101), revision: 2 }])).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
  });
});

describe('[web-api:organize] reparent', () => {
  const nest: ParentChange = { task: { id: id(101), ref: 'TASK-1' }, parent: { id: id(102), ref: 'TASK-2' }, expectedRevision: 3 };
  const promote: ParentChange = { task: { id: id(101), ref: 'TASK-1' }, parent: null, expectedRevision: 3 };

  it('[web-api:organize] is a POST with the revision and the parent (null promotes), with Idempotency-Key, and the validated response', async () => {
    const { api, seen } = scripted(
      json({ id: id(101), ref: 'TASK-1', parentTaskId: id(102), revision: 4 }),
      json({ id: id(101), ref: 'TASK-1', parentTaskId: null, revision: 5 }),
    );

    expect(await setParent(api, WS, nest)).toEqual({ ok: true, parentTaskId: id(102), revision: 4 });
    expect(await setParent(api, WS, promote)).toEqual({ ok: true, parentTaskId: null, revision: 5 });
    expect(seen.map((call) => [call.url, call.method, call.body])).toEqual([
      [`/api/workspaces/${WS}/tasks/${id(101)}/parent`, 'POST', { expectedRevision: 3, parentTaskId: id(102) }],
      [`/api/workspaces/${WS}/tasks/${id(101)}/parent`, 'POST', { expectedRevision: 3, parentTaskId: null }],
    ]);
    expect(seen.every((call) => call.key !== null)).toBe(true);
  });

  it('[web-api:organize] each refusal becomes the reason and the mock message', async () => {
    const outcome = async (change: ParentChange, ...responses: Response[]) => setParent(scripted(...responses).api, WS, change);

    expect(await outcome(nest, apiError(409, 'conflict', { reason: 'revision' }))).toEqual({
      ok: false,
      reason: 'conflict',
      message: 'TASK-1 changed while you were choosing. Open the task and try again.',
    });
    expect(await outcome(nest, invalid('parent_outside_list'))).toEqual({ ok: false, reason: 'invalid', message: 'The parent task must be in the same list.' });
    expect(await outcome(nest, invalid('parent_is_subtask'))).toEqual({ ok: false, reason: 'invalid', message: "TASK-2 is already a subtask: a subtask can't have subtasks." });
    expect(await outcome(nest, invalid('parent_is_self'))).toEqual({ ok: false, reason: 'invalid', message: "A task can't be its own parent." });
    expect(await outcome(nest, invalid('task_has_subtasks'))).toEqual({ ok: false, reason: 'invalid', message: 'TASK-1 has subtasks: promote or move them first.' });
    expect(await outcome(promote, invalid('already_root'))).toEqual({ ok: false, reason: 'invalid', message: 'TASK-1 is already a top-level task in the list.' });
    expect(await outcome(nest, invalid('parent_archived'))).toEqual({ ok: false, reason: 'not-found', message: 'The parent task no longer exists.' });
  });

  it('[web-api:organize] on 404, the task is reread: if it disappeared or was archived it is "the task"; if it exists it is "the parent task"', async () => {
    const gone = apiError(404, 'not_found', { resource: 'task' });

    expect(await setParent(scripted(gone, apiError(404, 'not_found', { resource: 'task' })).api, WS, nest)).toEqual({
      ok: false,
      reason: 'not-found',
      message: 'The task no longer exists.',
    });
    expect(await setParent(scripted(apiError(404, 'not_found', { resource: 'task' }), json(task(1, { id: id(101), archivedAt: '2026-11-07T12:00:00.000Z' }))).api, WS, nest)).toEqual({
      ok: false,
      reason: 'not-found',
      message: 'The task no longer exists.',
    });
    expect(await setParent(scripted(apiError(404, 'not_found', { resource: 'task' }), json(task(1, { id: id(101) }))).api, WS, nest)).toEqual({
      ok: false,
      reason: 'not-found',
      message: 'The parent task no longer exists.',
    });
  });

  it('[web-api:organize] unknown 422, 422 without fields, another 409 and a failure outside the API become failed, never server text', async () => {
    expect(await setParent(scripted(invalid('new_code')).api, WS, nest)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await setParent(scripted(apiError(422, 'validation')).api, WS, nest)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await setParent(scripted(apiError(409, 'conflict', { reason: 'idempotency' })).api, WS, promote)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    const broken = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };
    expect(await setParent(broken, WS, nest)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});

describe('[web-api:organize] reparent by the parent ref', () => {
  const subject = { id: id(101), ref: 'TASK-1' };

  it('[web-api:organize] the parent is read by ref and the POST carries its id and the revision the screen saw the task at', async () => {
    const { api, seen } = scripted(json(task(2)), json({ id: id(101), ref: 'TASK-1', parentTaskId: id(102), revision: 4 }));

    const result = await setParentByRef(api, WS, { task: subject, parentRef: 'TASK-2', expectedRevision: 3 });

    expect(result).toEqual({ ok: true, parentTaskId: id(102), revision: 4 });
    expect(seen.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/tasks/TASK-2`],
      ['POST', `/api/workspaces/${WS}/tasks/${id(101)}/parent`],
    ]);
    expect(seen[1]?.body).toEqual({ expectedRevision: 3, parentTaskId: id(102) });
  });

  it('[web-api:organize] a parent that no longer exists or is archived is refused without writing anything', async () => {
    const gone = scripted(apiError(404, 'not_found', { resource: 'task' }));
    const archived = scripted(json(task(2, { archivedAt: '2026-11-10T10:00:00.000Z' })));

    expect(await setParentByRef(gone.api, WS, { task: subject, parentRef: 'TASK-2', expectedRevision: 3 })).toEqual({ ok: false, reason: 'not-found', message: 'The parent task no longer exists.' });
    expect(await setParentByRef(archived.api, WS, { task: subject, parentRef: 'TASK-2', expectedRevision: 3 })).toEqual({ ok: false, reason: 'not-found', message: 'The parent task no longer exists.' });
    expect([...gone.seen, ...archived.seen].map((call) => call.method)).toEqual(['GET', 'GET']);
  });

  it('[web-api:organize] promote (null ref) does not read any parent and sends a null parentTaskId', async () => {
    const { api, seen } = scripted(json({ id: id(101), ref: 'TASK-1', parentTaskId: null, revision: 5 }));

    expect(await setParentByRef(api, WS, { task: subject, parentRef: null, expectedRevision: 3 })).toEqual({ ok: true, parentTaskId: null, revision: 5 });
    expect(seen.map((call) => call.method)).toEqual(['POST']);
    expect(seen[0]?.body).toEqual({ expectedRevision: 3, parentTaskId: null });
  });
});
