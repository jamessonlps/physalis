import {
  DeleteTaskResponse,
  ErrorResponse,
  ListTrashOutput,
  PurgeTrashedTaskResponse,
  RestoreFromTrashResponse,
  conflict,
  forbidden,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, SUMMARY, TASK, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const DELETE_URL = (workspace: string = WORKSPACE_ID, revision = 1) => `/workspaces/${workspace}/tasks/${TASK.id}?expectedRevision=${String(revision)}`;
const RESTORE_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/tasks/${TASK.id}/restore-from-trash`;
const PURGE_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/trash/${TASK.id}`;
const LIST_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/trash`;
const KEY = { 'Idempotency-Key': 'trash-1' };
const HEADERS = { ...BEARER, ...KEY };

const REF = { id: TASK.id, ref: TASK.ref, parentTaskId: null, revision: 2 };
const DELETED = DeleteTaskResponse.parse({ deletedAt: '2026-11-16T10:00:00.000Z', deleted: [REF] });
const RESTORED = RestoreFromTrashResponse.parse({ restored: [{ ...REF, revision: 3 }] });
const PURGED = PurgeTrashedTaskResponse.parse({ purged: [{ id: TASK.id, ref: TASK.ref }] });
const PAGE = ListTrashOutput.parse({
  items: [
    {
      kind: 'task',
      task: SUMMARY,
      deletedAt: '2026-11-16T10:00:00.000Z',
      deletedByActorId: ACTOR_ID,
      purgeAt: '2026-12-16T10:00:00.000Z',
      daysLeft: 30,
      origin: { listId: SUMMARY.listId, listName: 'List', folderName: null, spaceName: 'Space', available: true },
      subtaskCount: 1,
    },
  ],
  nextCursor: null,
  total: 1,
});

function create(overrides: Partial<ApiCore> = {}) {
  const deleteTask = vi.fn<ApiCore['deleteTask']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const restoreFromTrash = vi.fn<ApiCore['restoreFromTrash']>(() => Promise.resolve({ response: RESTORED, replayed: false }));
  const purgeTrashedTask = vi.fn<ApiCore['purgeTrashedTask']>(() => Promise.resolve({ response: PURGED, replayed: false }));
  const listTrash = vi.fn<ApiCore['listTrash']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { deleteTask, restoreFromTrash, purgeTrashedTask, listTrash, ...overrides } }), deleteTask, restoreFromTrash, purgeTrashedTask, listTrash };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const WRITES = [
  { name: 'delete', method: 'DELETE', url: DELETE_URL() },
  { name: 'restore', method: 'POST', url: RESTORE_URL() },
  { name: 'delete permanently', method: 'DELETE', url: PURGE_URL() },
] as const;

describe('[api:trash-routes] trash routes', () => {
  it('[api:trash-routes] the writes pass the id, the revision and the key to the core and return its response with 200, without the replay header', async () => {
    const { app, deleteTask, restoreFromTrash, purgeTrashedTask } = create();

    const deleted = await app.request(DELETE_URL(WORKSPACE_ID, 4), { method: 'DELETE', headers: HEADERS });
    const restored = await app.request(RESTORE_URL(), { method: 'POST', headers: HEADERS });
    const purged = await app.request(PURGE_URL(), { method: 'DELETE', headers: HEADERS });

    expect([deleted.status, restored.status, purged.status]).toEqual([200, 200, 200]);
    expect([deleted.headers.get('Idempotency-Replayed'), restored.headers.get('Idempotency-Replayed'), purged.headers.get('Idempotency-Replayed')]).toEqual([null, null, null]);
    expect(DeleteTaskResponse.parse(await deleted.json())).toEqual(DELETED);
    expect(RestoreFromTrashResponse.parse(await restored.json())).toEqual(RESTORED);
    expect(PurgeTrashedTaskResponse.parse(await purged.json())).toEqual(PURGED);
    expect(deleteTask).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: deleted.headers.get('X-Trace-Id') }, TASK.id, { expectedRevision: 4 }, 'trash-1');
    expect(restoreFromTrash).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: restored.headers.get('X-Trace-Id') }, TASK.id, 'trash-1');
    expect(purgeTrashedTask).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: purged.headers.get('X-Trace-Id') }, TASK.id, 'trash-1');
  });

  it.each(WRITES)('[api:trash-routes] $name: repeating returns 200 with Idempotency-Replayed: true', async ({ method, url }) => {
    const { app } = create({
      deleteTask: () => Promise.resolve({ response: DELETED, replayed: true }),
      restoreFromTrash: () => Promise.resolve({ response: RESTORED, replayed: true }),
      purgeTrashedTask: () => Promise.resolve({ response: PURGED, replayed: true }),
    });

    const response = await app.request(url, { method, headers: HEADERS });

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it.each(WRITES)('[api:trash-routes] $name: without Idempotency-Key, or with an invalid key, returns 422 at the header, without calling the core', async ({ method, url }) => {
    const { app, deleteTask, restoreFromTrash, purgeTrashedTask } = create();

    const missing = await issuesOf(await app.request(url, { method, headers: BEARER }));
    const spaced = await issuesOf(await app.request(url, { method, headers: { ...BEARER, 'Idempotency-Key': 'has space' } }));

    expect(missing).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(spaced.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(deleteTask.mock.calls.length + restoreFromTrash.mock.calls.length + purgeTrashedTask.mock.calls.length).toBe(0);
  });

  it('[api:trash-routes] the expected revision is required and an integer, and the path id is a UUID, without echoing the value', async () => {
    const { app, deleteTask } = create();
    const base = `/workspaces/${WORKSPACE_ID}/tasks/${TASK.id}`;

    expect(await issuesOf(await app.request(base, { method: 'DELETE', headers: HEADERS }))).toEqual([{ path: ['query', 'expectedRevision'], code: 'invalid_type' }]);
    expect(await issuesOf(await app.request(`${base}?expectedRevision=0`, { method: 'DELETE', headers: HEADERS }))).toEqual([{ path: ['query', 'expectedRevision'], code: 'too_small' }]);
    expect(await issuesOf(await app.request(`${base}?expectedRevision=1.5`, { method: 'DELETE', headers: HEADERS }))).toEqual([{ path: ['query', 'expectedRevision'], code: 'invalid_type' }]);
    const badId = await app.request(`/workspaces/${WORKSPACE_ID}/tasks/SECRET-id?expectedRevision=1`, { method: 'DELETE', headers: HEADERS });
    const text = await badId.clone().text();
    expect((await issuesOf(badId)).map((issue) => issue.path.join('.'))).toEqual(['path.task']);
    expect(text).not.toContain('SECRET');
    expect(deleteTask).not.toHaveBeenCalled();
  });

  it('[api:trash-routes] the core’s errors come out with the code, the resource and the reason: 404, 409 for revision and key, and the 422s not_in_trash, list_gone and parent_in_trash', async () => {
    const missing = create({ deleteTask: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const response404 = await missing.app.request(DELETE_URL(), { method: 'DELETE', headers: HEADERS });
    expect(response404.status).toBe(404);
    expect(ErrorResponse.parse(await response404.json()).error.details).toEqual({ resource: 'task' });

    const stale = create({ deleteTask: () => Promise.reject(new DomainFailure(conflict('revision'))) });
    const response409 = await stale.app.request(DELETE_URL(), { method: 'DELETE', headers: HEADERS });
    expect(response409.status).toBe(409);
    expect(ErrorResponse.parse(await response409.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'revision' }, traceId: response409.headers.get('X-Trace-Id') });

    const reused = create({ restoreFromTrash: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });
    const reusedResponse = await reused.app.request(RESTORE_URL(), { method: 'POST', headers: HEADERS });
    expect(reusedResponse.status).toBe(409);
    expect(ErrorResponse.parse(await reusedResponse.json()).error.details).toEqual({ reason: 'idempotency' });

    const refuse = (code: string) => Promise.reject(new DomainFailure(validation([{ path: ['taskId'], code }])));
    const refused = create({ restoreFromTrash: () => refuse('list_gone'), purgeTrashedTask: () => refuse('not_in_trash') });
    expect(await issuesOf(await refused.app.request(RESTORE_URL(), { method: 'POST', headers: HEADERS }))).toEqual([{ path: ['taskId'], code: 'list_gone' }]);
    expect(await issuesOf(await refused.app.request(PURGE_URL(), { method: 'DELETE', headers: HEADERS }))).toEqual([{ path: ['taskId'], code: 'not_in_trash' }]);
    const parent = create({ restoreFromTrash: () => refuse('parent_in_trash') });
    expect(await issuesOf(await parent.app.request(RESTORE_URL(), { method: 'POST', headers: HEADERS }))).toEqual([{ path: ['taskId'], code: 'parent_in_trash' }]);
  });

  it.each(WRITES)('[api:trash-routes] $name: the agent gets 403 from the core; the MCP token, 401; without credentials, 403; the cookie with an allowed Origin opens', async ({ method, url }) => {
    const refusing = create({
      deleteTask: () => Promise.reject(new DomainFailure(forbidden())),
      restoreFromTrash: () => Promise.reject(new DomainFailure(forbidden())),
      purgeTrashedTask: () => Promise.reject(new DomainFailure(forbidden())),
    });
    const agent = await refusing.app.request(url, { method, headers: HEADERS });
    expect(agent.status).toBe(403);
    expect(ErrorResponse.parse(await agent.json()).error.code).toBe('forbidden');

    const { app, deleteTask, restoreFromTrash, purgeTrashedTask } = create();
    const mcp = await app.request(url, { method, headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY } });
    const none = await app.request(url, { method, headers: KEY });
    const evil = await app.request(url, { method, headers: { ...HEADERS, Origin: 'http://evil.example' } });
    const cookie = await app.request(url, { method, headers: { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY } });

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(deleteTask.mock.calls.length + restoreFromTrash.mock.calls.length + purgeTrashedTask.mock.calls.length).toBe(1);
  });

  it.each(WRITES)('[api:trash-routes] $name: a workspace the person is not a member of returns 404 for the workspace, without calling the core', async ({ name, method }) => {
    const { app, deleteTask, restoreFromTrash, purgeTrashedTask } = create();
    const url = name === 'delete' ? DELETE_URL(OTHER_WORKSPACE_ID) : name === 'restore' ? RESTORE_URL(OTHER_WORKSPACE_ID) : PURGE_URL(OTHER_WORKSPACE_ID);

    const response = await app.request(url, { method, headers: HEADERS });

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    expect(deleteTask.mock.calls.length + restoreFromTrash.mock.calls.length + purgeTrashedTask.mock.calls.length).toBe(0);
  });

  it('[api:trash-routes] the list passes cursor and limit to the core; without them, the input is empty', async () => {
    const { app, listTrash } = create();

    const plain = await app.request(LIST_URL(), { headers: BEARER });
    const filtered = await app.request(`${LIST_URL()}?cursor=abc&limit=10`, { headers: BEARER });

    expect([plain.status, filtered.status]).toEqual([200, 200]);
    expect(ListTrashOutput.parse(await plain.json())).toEqual(PAGE);
    expect(listTrash.mock.calls.map((call) => call[1])).toEqual([{}, { cursor: 'abc', limit: 10 }]);
    expect(listTrash.mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: plain.headers.get('X-Trace-Id') });
  });

  it.each([
    ['limit=0', ['query', 'limit'], 'too_small'],
    ['limit=101', ['query', 'limit'], 'too_big'],
    ['limit=many', ['query', 'limit'], 'invalid_type'],
    ['cursor=', ['query', 'cursor'], 'too_small'],
  ])('[api:trash-routes] the list’s query %s returns 422 pointing at the field, without calling the core', async (query, path, code) => {
    const { app, listTrash } = create();

    expect(await issuesOf(await app.request(`${LIST_URL()}?${query}`, { headers: BEARER }))).toEqual([{ path, code }]);
    expect(listTrash).not.toHaveBeenCalled();
  });

  it('[api:trash-routes] the list: a core error comes out as it arrived, including the agent’s 403; the MCP token and the lack of credentials return 401; another workspace returns 404', async () => {
    const refuse = vi.fn<ApiCore['listTrash']>(() => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'invalid_cursor' }]))));
    const { app } = create({ listTrash: refuse });

    expect(await issuesOf(await app.request(`${LIST_URL()}?cursor=abc`, { headers: BEARER }))).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    const mcp = await app.request(LIST_URL(), { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const none = await app.request(LIST_URL());
    const other = await app.request(LIST_URL(OTHER_WORKSPACE_ID), { headers: BEARER });
    const agent = create({ listTrash: () => Promise.reject(new DomainFailure(forbidden())) });

    expect([mcp.status, none.status, other.status, (await agent.app.request(LIST_URL(), { headers: BEARER })).status]).toEqual([401, 401, 404, 403]);
    expect(ErrorResponse.parse(await other.json()).error.details).toEqual({ resource: 'workspace' });
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});
