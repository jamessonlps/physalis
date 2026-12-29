import {
  ErrorResponse,
  ListId,
  MoveTasksResponse,
  SetTaskParentResponse,
  StatusId,
  TaskId,
  UndoMoveTasksResponse,
  conflict,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TASK, TOKEN, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const DESTINATION = ListId.parse('019a0000-0000-7000-8000-000000001150');
const MOTHER = TaskId.parse('019a0000-0000-7000-8000-000000001202');
const DONE = StatusId.parse('019a0000-0000-7000-8000-000000001103');
const MOVE_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/move`;
const UNDO_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/move/undo`;
const PARENT_URL = (task: string = TASK.id, workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/${task}/parent`;
const KEY = { 'Idempotency-Key': 'organize-1' };
const HEADERS = { ...BEARER, ...KEY };

const MOVE_BODY = { tasks: [{ taskId: TASK.id, expectedRevision: 1 }], toListId: DESTINATION, statusMap: [{ fromStatusId: TASK.statusId, toStatusId: DONE }] };
const UNDO_BODY = { moves: [{ taskId: TASK.id, revision: 2 }] };
const PARENT_BODY = { expectedRevision: 1, parentTaskId: MOTHER };

const MOVED = MoveTasksResponse.parse({ toListId: DESTINATION, moved: [{ id: TASK.id, ref: TASK.ref, statusId: DONE, parentTaskId: null, revision: 2 }] });
const UNDONE = UndoMoveTasksResponse.parse({ items: [{ id: TASK.id, ref: TASK.ref, effect: 'restored', reason: null }] });
const PARENTED = SetTaskParentResponse.parse({ id: TASK.id, ref: TASK.ref, parentTaskId: MOTHER, revision: 2 });

function create(overrides: Partial<ApiCore> = {}) {
  const moveTasks = vi.fn<ApiCore['moveTasks']>(() => Promise.resolve({ response: MOVED, replayed: false }));
  const undoMoveTasks = vi.fn<ApiCore['undoMoveTasks']>(() => Promise.resolve({ response: UNDONE, replayed: false }));
  const setTaskParent = vi.fn<ApiCore['setTaskParent']>(() => Promise.resolve({ response: PARENTED, replayed: false }));
  const getTask = vi.fn<ApiCore['getTask']>(() => Promise.resolve(TASK));
  return { ...createTestApp({ core: { moveTasks, undoMoveTasks, setTaskParent, getTask, ...overrides } }), moveTasks, undoMoveTasks, setTaskParent, getTask };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ROUTES = [
  { name: 'move', url: MOVE_URL(), body: MOVE_BODY },
  { name: 'undo', url: UNDO_URL(), body: UNDO_BODY },
  { name: 'reparent', url: PARENT_URL(), body: PARENT_BODY },
] as const;

describe('[api:move-routes] routes to move, undo and reparent', () => {
  it('[api:move-routes] move passes the body and the key to the core and returns its response with 200, without the replay header', async () => {
    const { app, moveTasks } = create();

    const response = await app.request(MOVE_URL(), jsonInit(MOVE_BODY, HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(MoveTasksResponse.parse(await response.json())).toEqual(MOVED);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(moveTasks).toHaveBeenCalledWith(ctx, MOVE_BODY, 'organize-1');
  });

  it('[api:move-routes] undo passes the id and revision pairs to the core and returns the effect on each task', async () => {
    const { app, undoMoveTasks } = create();

    const response = await app.request(UNDO_URL(), jsonInit(UNDO_BODY, HEADERS));

    expect(response.status).toBe(200);
    expect(UndoMoveTasksResponse.parse(await response.json())).toEqual(UNDONE);
    expect(undoMoveTasks.mock.calls[0]?.[1]).toEqual(UNDO_BODY);
    expect(undoMoveTasks.mock.calls[0]?.[2]).toBe('organize-1');
  });

  it('[api:move-routes] reparent passes the route id, the revision and the parent (null promotes), without rereading the task', async () => {
    const { app, setTaskParent, getTask } = create();

    const nest = await app.request(PARENT_URL(), jsonInit(PARENT_BODY, HEADERS));
    const promote = await app.request(PARENT_URL(), jsonInit({ expectedRevision: 4, parentTaskId: null }, { ...BEARER, 'Idempotency-Key': 'organize-2' }));

    expect([nest.status, promote.status]).toEqual([200, 200]);
    expect(SetTaskParentResponse.parse(await nest.json())).toEqual(PARENTED);
    expect(setTaskParent.mock.calls.map((call) => call[1])).toEqual([
      { taskId: TASK.id, expectedRevision: 1, parentTaskId: MOTHER },
      { taskId: TASK.id, expectedRevision: 4, parentTaskId: null },
    ]);
    expect(getTask).not.toHaveBeenCalled();
  });

  it('[api:move-routes] the ref in {task} is resolved to the id by the core before reparenting; a ref that does not exist returns 404 without reparenting', async () => {
    const { app, setTaskParent, getTask } = create();

    const response = await app.request(PARENT_URL('task-1'), jsonInit(PARENT_BODY, HEADERS));

    expect(response.status).toBe(200);
    expect(getTask).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), 'task-1');
    expect(setTaskParent.mock.calls[0]?.[1].taskId).toBe(TASK.id);

    const missing = create({ getTask: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const gone = await missing.app.request(PARENT_URL('TASK-99'), jsonInit(PARENT_BODY, HEADERS));
    expect(gone.status).toBe(404);
    expect(missing.setTaskParent).not.toHaveBeenCalled();
  });

  it.each(ROUTES)('[api:move-routes] $name: repeating returns 200 with Idempotency-Replayed: true', async ({ url, body }) => {
    const { app } = create({
      moveTasks: () => Promise.resolve({ response: MOVED, replayed: true }),
      undoMoveTasks: () => Promise.resolve({ response: UNDONE, replayed: true }),
      setTaskParent: () => Promise.resolve({ response: PARENTED, replayed: true }),
    });

    const response = await app.request(url, jsonInit(body, HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it.each(ROUTES)('[api:move-routes] $name: without Idempotency-Key, or with an invalid key, returns 422 at the header, without calling the core', async ({ url, body }) => {
    const { app, moveTasks, undoMoveTasks, setTaskParent } = create();

    const missing = await issuesOf(await app.request(url, jsonInit(body, BEARER)));
    const spaced = await issuesOf(await app.request(url, jsonInit(body, { ...BEARER, 'Idempotency-Key': 'has space' })));

    expect(missing).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(spaced.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    for (const spy of [moveTasks, undoMoveTasks, setTaskParent]) expect(spy).not.toHaveBeenCalled();
  });

  it('[api:move-routes] invalid bodies return 422 at the field, without calling the core and without echoing the value', async () => {
    const { app, moveTasks, undoMoveTasks, setTaskParent } = create();

    const noTasks = await issuesOf(await app.request(MOVE_URL(), jsonInit({ tasks: [], toListId: DESTINATION }, HEADERS)));
    const badList = await app.request(MOVE_URL(), jsonInit({ tasks: MOVE_BODY.tasks, toListId: 'SECRET-list' }, HEADERS));
    const text = await badList.clone().text();
    const tooMany = await issuesOf(await app.request(UNDO_URL(), jsonInit({ moves: Array.from({ length: 1001 }, () => UNDO_BODY.moves[0]) }, HEADERS)));
    const noParent = await issuesOf(await app.request(PARENT_URL(), jsonInit({ expectedRevision: 1 }, HEADERS)));
    const malformed = await app.request(MOVE_URL(), { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: '{"tasks": ' });

    expect(noTasks).toEqual([{ path: ['body', 'tasks'], code: 'too_small' }]);
    expect((await issuesOf(badList)).map((issue) => issue.path.join('.'))).toEqual(['body.toListId']);
    expect(text).not.toContain('SECRET');
    expect(tooMany).toEqual([{ path: ['body', 'moves'], code: 'too_big' }]);
    expect(noParent).toEqual([{ path: ['body', 'parentTaskId'], code: 'invalid_type' }]);
    expect(await issuesOf(malformed)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
    for (const spy of [moveTasks, undoMoveTasks, setTaskParent]) expect(spy).not.toHaveBeenCalled();
  });

  it('[api:move-routes] 404 and 409 from the core come out with the resource and the reason; 422 from the core comes out with its codes', async () => {
    const { app } = create({
      moveTasks: () => Promise.reject(new DomainFailure(notFound('list'))),
      undoMoveTasks: () => Promise.reject(new DomainFailure(conflict('idempotency'))),
      setTaskParent: () => Promise.reject(new DomainFailure(conflict('revision'))),
    });

    const missing = await app.request(MOVE_URL(), jsonInit(MOVE_BODY, HEADERS));
    const reused = await app.request(UNDO_URL(), jsonInit(UNDO_BODY, HEADERS));
    const stale = await app.request(PARENT_URL(), jsonInit(PARENT_BODY, HEADERS));

    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'list' });
    expect(reused.status).toBe(409);
    expect(ErrorResponse.parse(await reused.json()).error.details).toEqual({ reason: 'idempotency' });
    expect(stale.status).toBe(409);
    expect(ErrorResponse.parse(await stale.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'revision' }, traceId: stale.headers.get('X-Trace-Id') });

    const refused = create({
      moveTasks: () => Promise.reject(new DomainFailure(validation([{ path: ['toListId'], code: 'same_list' }]))),
      setTaskParent: () => Promise.reject(new DomainFailure(validation([{ path: ['parentTaskId'], code: 'parent_is_subtask' }]))),
    });
    expect(await issuesOf(await refused.app.request(MOVE_URL(), jsonInit(MOVE_BODY, HEADERS)))).toEqual([{ path: ['toListId'], code: 'same_list' }]);
    expect(await issuesOf(await refused.app.request(PARENT_URL(), jsonInit(PARENT_BODY, HEADERS)))).toEqual([{ path: ['parentTaskId'], code: 'parent_is_subtask' }]);
  });

  it.each(ROUTES)('[api:move-routes] $name: the MCP token gets 401; without credentials, 403; the cookie with an allowed Origin opens', async ({ url, body }) => {
    const { app, moveTasks, undoMoveTasks, setTaskParent } = create();

    const mcp = await app.request(url, jsonInit(body, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const none = await app.request(url, jsonInit(body, KEY));
    const evil = await app.request(url, jsonInit(body, { ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(url, jsonInit(body, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(moveTasks.mock.calls.length + undoMoveTasks.mock.calls.length + setTaskParent.mock.calls.length).toBe(1);
  });

  it.each(ROUTES)('[api:move-routes] $name: a workspace the person is not a member of returns 404 for the workspace, without calling the core', async ({ name, body }) => {
    const { app, moveTasks, undoMoveTasks, setTaskParent, getTask } = create();
    const url = name === 'move' ? MOVE_URL(OTHER_WORKSPACE_ID) : name === 'undo' ? UNDO_URL(OTHER_WORKSPACE_ID) : PARENT_URL('TASK-1', OTHER_WORKSPACE_ID);

    const response = await app.request(url, jsonInit(body, HEADERS));

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    for (const spy of [moveTasks, undoMoveTasks, setTaskParent, getTask]) expect(spy).not.toHaveBeenCalled();
  });
});
