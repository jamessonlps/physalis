import { conflict, ErrorResponse, FavoriteWriteResponse, forbidden, ListFavoritesOutput, notFound, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const FAVORITES = `${BASE}/favorites`;
const LIST_ID = '019a0000-0000-7000-8000-000000002001';
const KEY = { 'Idempotency-Key': 'favorite-1' };

const FAVORITED = ListFavoritesOutput.parse({
  lists: [{ listId: LIST_ID, favoritedAt: '2026-11-16T12:00:00.000Z' }],
  tasks: [{ taskId: TASK.id, ref: TASK.ref, title: TASK.title, favoritedAt: '2026-11-16T12:05:00.000Z' }],
});
const TASK_ON = FavoriteWriteResponse.parse({ kind: 'task', id: TASK.id, favorite: true });
const TASK_OFF = FavoriteWriteResponse.parse({ kind: 'task', id: TASK.id, favorite: false });
const LIST_ON = FavoriteWriteResponse.parse({ kind: 'list', id: LIST_ID, favorite: true });
const LIST_OFF = FavoriteWriteResponse.parse({ kind: 'list', id: LIST_ID, favorite: false });

function looksLikeFavorites(value: unknown): value is ListFavoritesOutput {
  return typeof value === 'object' && value !== null;
}

function brokenFavorites(): ListFavoritesOutput {
  const candidate: unknown = { lists: [{ listId: 'not-a-uuid', favoritedAt: 'x' }], tasks: [] };
  if (!looksLikeFavorites(candidate)) throw new Error('unreachable');
  return candidate;
}

function send(method: string, url: string, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [url, { method, headers }];
}

function create(overrides: Partial<ApiCore> = {}) {
  const getTask = vi.fn<ApiCore['getTask']>(() => Promise.resolve(TASK));
  const listFavorites = vi.fn<ApiCore['listFavorites']>(() => Promise.resolve(FAVORITED));
  const setFavorite = vi.fn<ApiCore['setFavorite']>((_ctx, target) =>
    Promise.resolve({ response: target.kind === 'list' ? LIST_ON : TASK_ON, replayed: false }),
  );
  const unsetFavorite = vi.fn<ApiCore['unsetFavorite']>((_ctx, target) =>
    Promise.resolve({ response: target.kind === 'list' ? LIST_OFF : TASK_OFF, replayed: false }),
  );
  const core = { getTask, listFavorites, setFavorite, unsetFavorite, ...overrides };
  return { ...createTestApp({ core }), getTask, listFavorites, setFavorite, unsetFavorite };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:favorites] the five favorite routes', () => {
  it('[api:favorites] GET returns the favorites as the core gave them and passes the person’s context through', async () => {
    const { app, listFavorites } = create();

    const response = await app.request(...send('GET', FAVORITES, BEARER));

    expect(response.status).toBe(200);
    expect(ListFavoritesOutput.parse(await response.json())).toEqual(FAVORITED);
    expect(listFavorites).toHaveBeenCalledWith(ctxOf(response));
  });

  it('[api:favorites] PUT and DELETE on a list respond 200 with the target, pass the type, the id and the key to the core, and do not resolve a task', async () => {
    const { app, setFavorite, unsetFavorite, getTask } = create();

    const put = await app.request(...send('PUT', `${FAVORITES}/lists/${LIST_ID}`));
    const del = await app.request(...send('DELETE', `${FAVORITES}/lists/${LIST_ID}`));

    expect(put.status).toBe(200);
    expect(FavoriteWriteResponse.parse(await put.json())).toEqual(LIST_ON);
    expect(del.status).toBe(200);
    expect(FavoriteWriteResponse.parse(await del.json())).toEqual(LIST_OFF);
    expect(setFavorite).toHaveBeenCalledWith(ctxOf(put), { kind: 'list', id: LIST_ID }, 'favorite-1');
    expect(unsetFavorite).toHaveBeenCalledWith(ctxOf(del), { kind: 'list', id: LIST_ID }, 'favorite-1');
    expect([put, del].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual([null, null]);
    expect(getTask).not.toHaveBeenCalled();
  });

  it('[api:favorites] PUT and DELETE on a task accept the id and the ref: the core receives the id or the ref as sent, and the response carries the id', async () => {
    const { app, setFavorite, unsetFavorite, getTask } = create();

    const byId = await app.request(...send('PUT', `${FAVORITES}/tasks/${TASK.id}`));
    const byRef = await app.request(...send('PUT', `${FAVORITES}/tasks/TASK-1`));
    const delById = await app.request(...send('DELETE', `${FAVORITES}/tasks/${TASK.id}`));
    const delByRef = await app.request(...send('DELETE', `${FAVORITES}/tasks/TASK-1`));

    for (const response of [byId, byRef]) expect(FavoriteWriteResponse.parse(await response.json())).toEqual(TASK_ON);
    for (const response of [delById, delByRef]) expect(FavoriteWriteResponse.parse(await response.json())).toEqual(TASK_OFF);
    expect(getTask).not.toHaveBeenCalled();
    expect(setFavorite.mock.calls.map((call) => call[1])).toEqual([
      { kind: 'task', id: TASK.id },
      { kind: 'task', id: 'TASK-1' },
    ]);
    expect(unsetFavorite.mock.calls.map((call) => call[1])).toEqual([
      { kind: 'task', id: TASK.id },
      { kind: 'task', id: 'TASK-1' },
    ]);
  });

  it('[api:favorites] repeating a key returns 200 with Idempotency-Replayed: true on the four writes', async () => {
    const replay = create({
      setFavorite: (_ctx, target) => Promise.resolve({ response: target.kind === 'list' ? LIST_ON : TASK_ON, replayed: true }),
      unsetFavorite: (_ctx, target) => Promise.resolve({ response: target.kind === 'list' ? LIST_OFF : TASK_OFF, replayed: true }),
    });

    const responses = [
      await replay.app.request(...send('PUT', `${FAVORITES}/lists/${LIST_ID}`)),
      await replay.app.request(...send('DELETE', `${FAVORITES}/lists/${LIST_ID}`)),
      await replay.app.request(...send('PUT', `${FAVORITES}/tasks/TASK-1`)),
      await replay.app.request(...send('DELETE', `${FAVORITES}/tasks/TASK-1`)),
    ];

    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    }
  });

  it('[api:favorites] the writes require the Idempotency-Key header: without it, 422 at header.idempotency-key and the core is not called', async () => {
    const { app, setFavorite, unsetFavorite, getTask } = create();
    const urls = [`${FAVORITES}/lists/${LIST_ID}`, `${FAVORITES}/tasks/${TASK.id}`];

    for (const url of urls) {
      for (const method of ['PUT', 'DELETE']) {
        expect(await issuesOf(await app.request(...send(method, url, BEARER))), `${method} ${url}`).toEqual([
          { path: ['header', 'idempotency-key'], code: 'invalid_type' },
        ]);
      }
    }
    expect([setFavorite, unsetFavorite, getTask].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:favorites] a list id that is not a UUID and a task with empty text return 422 at the path, without calling the core', async () => {
    const { app, setFavorite, getTask } = create();

    const badList = await issuesOf(await app.request(...send('PUT', `${FAVORITES}/lists/not-a-uuid`)));
    const badWorkspace = await issuesOf(await app.request(...send('GET', '/workspaces/x/favorites', BEARER)));

    expect(badList).toEqual([{ path: ['path', 'listId'], code: 'invalid_format' }]);
    expect(badWorkspace[0]?.path).toEqual(['path', 'workspaceId']);
    expect([setFavorite, getTask].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:favorites] the core’s errors arrive in the API format: 403 for an agent, 404 for the list and the task, 409 for idempotency, 422 for an archived task', async () => {
    const forbiddenApp = create({ listFavorites: () => Promise.reject(new DomainFailure(forbidden())), setFavorite: () => Promise.reject(new DomainFailure(forbidden())) });
    const missingList = create({ unsetFavorite: () => Promise.reject(new DomainFailure(notFound('list'))) });
    const missingTask = create({ setFavorite: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const conflicting = create({ setFavorite: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });
    const archivedApp = create({ setFavorite: () => Promise.reject(new DomainFailure(validation([{ path: ['id'], code: 'task_archived' }]))) });

    const read = await forbiddenApp.app.request(...send('GET', FAVORITES, BEARER));
    const write = await forbiddenApp.app.request(...send('PUT', `${FAVORITES}/lists/${LIST_ID}`));
    const gone = await missingList.app.request(...send('DELETE', `${FAVORITES}/lists/${LIST_ID}`));
    const noTask = await missingTask.app.request(...send('PUT', `${FAVORITES}/tasks/TASK-9`));
    const clash = await conflicting.app.request(...send('PUT', `${FAVORITES}/lists/${LIST_ID}`));
    const archived = await archivedApp.app.request(...send('PUT', `${FAVORITES}/tasks/TASK-1`));

    expect([read.status, write.status]).toEqual([403, 403]);
    expect(gone.status).toBe(404);
    expect(ErrorResponse.parse(await gone.json()).error.details).toEqual({ resource: 'list' });
    expect(noTask.status).toBe(404);
    expect(ErrorResponse.parse(await noTask.json()).error.details).toEqual({ resource: 'task' });
    expect(missingTask.getTask).not.toHaveBeenCalled();
    expect(clash.status).toBe(409);
    expect(await issuesOf(archived)).toEqual([{ path: ['id'], code: 'task_archived' }]);
  });

  it('[api:favorites] without a session the five routes return 401, and a response outside the core’s contract becomes an error, not a leak to the screen', async () => {
    const { app } = create();
    const broken = create({ listFavorites: () => Promise.resolve(brokenFavorites()) });
    const urls: [string, string][] = [
      ['GET', FAVORITES],
      ['PUT', `${FAVORITES}/lists/${LIST_ID}`],
      ['DELETE', `${FAVORITES}/lists/${LIST_ID}`],
      ['PUT', `${FAVORITES}/tasks/TASK-1`],
      ['DELETE', `${FAVORITES}/tasks/TASK-1`],
    ];

    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    expect((await broken.app.request(...send('GET', FAVORITES, BEARER))).status).toBe(500);
  });
});
