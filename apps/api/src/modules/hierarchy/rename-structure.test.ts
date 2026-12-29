import { ErrorResponse, RenameFolderResponse, RenameListResponse, RenameSpaceResponse, conflict, forbidden, notFound, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, ORIGIN, OTHER_WORKSPACE_ID, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const SPACE_ID = '019a0000-0000-7000-8000-000000001010';
const FOLDER_ID = '019a0000-0000-7000-8000-000000001020';
const LIST_ID = '019a0000-0000-7000-8000-000000001030';
const KEY = { 'Idempotency-Key': 'rename-1' };

const SPACE = RenameSpaceResponse.parse({ id: SPACE_ID, name: 'Product' });
const FOLDER = RenameFolderResponse.parse({ id: FOLDER_ID, spaceId: SPACE_ID, name: 'Q4' });
const LIST = RenameListResponse.parse({ id: LIST_ID, spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'Backlog' });

const URLS = { space: `${BASE}/spaces/${SPACE_ID}`, folder: `${BASE}/folders/${FOLDER_ID}`, list: `${BASE}/lists/${LIST_ID}` } as const;

function patch(url: string, body: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }];
}

function create(overrides: Partial<ApiCore> = {}) {
  const renameSpace = vi.fn<ApiCore['renameSpace']>(() => Promise.resolve({ response: SPACE, replayed: false }));
  const renameFolder = vi.fn<ApiCore['renameFolder']>(() => Promise.resolve({ response: FOLDER, replayed: false }));
  const renameList = vi.fn<ApiCore['renameList']>(() => Promise.resolve({ response: LIST, replayed: false }));
  return { ...createTestApp({ core: { renameSpace, renameFolder, renameList, ...overrides } }), renameSpace, renameFolder, renameList };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('[api:rename-structure] PATCH of space, folder and list', () => {
  it('[api:rename-structure] renaming the space returns 200 with the renamed node and passes the route id, the trimmed name, the key and the session actor to the core', async () => {
    const { app, renameSpace } = create();

    const response = await app.request(...patch(URLS.space, { name: '  Product  ' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(RenameSpaceResponse.parse(await response.json())).toEqual(SPACE);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(renameSpace).toHaveBeenCalledWith(ctx, SPACE_ID, { name: 'Product' }, 'rename-1');
  });

  it('[api:rename-structure] renaming the folder returns the node with the space it sits in, and renaming the list returns it with its space and folder', async () => {
    const { app, renameFolder, renameList } = create();

    const folder = await app.request(...patch(URLS.folder, { name: 'Q4' }));
    const list = await app.request(...patch(URLS.list, { name: 'Backlog' }));

    expect([folder.status, list.status]).toEqual([200, 200]);
    expect(RenameFolderResponse.parse(await folder.json())).toEqual(FOLDER);
    expect(RenameListResponse.parse(await list.json())).toEqual(LIST);
    expect(renameFolder.mock.calls[0]?.slice(1)).toEqual([FOLDER_ID, { name: 'Q4' }, 'rename-1']);
    expect(renameList.mock.calls[0]?.slice(1)).toEqual([LIST_ID, { name: 'Backlog' }, 'rename-1']);
  });

  it('[api:rename-structure] a list directly in the space comes back with folderId null', async () => {
    const direct = RenameListResponse.parse({ ...LIST, folderId: null });
    const { app } = create({ renameList: () => Promise.resolve({ response: direct, replayed: false }) });

    const response = await app.request(...patch(URLS.list, { name: 'Backlog' }));

    expect(RenameListResponse.parse(await response.json()).folderId).toBeNull();
  });

  it('[api:rename-structure] repeating returns 200 with Idempotency-Replayed: true and the stored response, on the three routes', async () => {
    const { app } = create({
      renameSpace: () => Promise.resolve({ response: SPACE, replayed: true }),
      renameFolder: () => Promise.resolve({ response: FOLDER, replayed: true }),
      renameList: () => Promise.resolve({ response: LIST, replayed: true }),
    });

    const responses = [
      await app.request(...patch(URLS.space, { name: 'Product' })),
      await app.request(...patch(URLS.folder, { name: 'Q4' })),
      await app.request(...patch(URLS.list, { name: 'Backlog' })),
    ];

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(responses.map((response) => response.headers.get('Idempotency-Replayed'))).toEqual(['true', 'true', 'true']);
    expect(RenameSpaceResponse.parse(await responses[0]?.json())).toEqual(SPACE);
  });

  it('[api:rename-structure] without the Idempotency-Key header, or with an invalid key, returns 422 at header.idempotency-key, without calling the core', async () => {
    const { app, renameSpace, renameFolder, renameList } = create();

    const missing = await app.request(...patch(URLS.space, { name: 'x' }, BEARER));
    const tooLong = await app.request(...patch(URLS.folder, { name: 'x' }, { ...BEARER, 'Idempotency-Key': 'k'.repeat(201) }));
    const spaces = await app.request(...patch(URLS.list, { name: 'x' }, { ...BEARER, 'Idempotency-Key': 'has space' }));

    expect(await issuesOf(missing)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await issuesOf(tooLong)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect((await issuesOf(spaces)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect([renameSpace, renameFolder, renameList].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:rename-structure] an invalid name (empty, only spaces, too long, or missing) returns 422 at body.name, without calling the core', async () => {
    const { app, renameSpace } = create();

    const blank = await app.request(...patch(URLS.space, { name: '   ' }));
    const tooLong = await app.request(...patch(URLS.space, { name: 'a'.repeat(201) }));
    const absent = await app.request(...patch(URLS.space, {}));
    const notText = await app.request(...patch(URLS.space, { name: 42 }));

    expect(await issuesOf(blank)).toEqual([{ path: ['body', 'name'], code: 'too_small' }]);
    expect(await issuesOf(tooLong)).toEqual([{ path: ['body', 'name'], code: 'too_big' }]);
    expect(await issuesOf(absent)).toEqual([{ path: ['body', 'name'], code: 'invalid_type' }]);
    expect(await issuesOf(notText)).toEqual([{ path: ['body', 'name'], code: 'invalid_type' }]);
    expect(renameSpace).not.toHaveBeenCalled();
  });

  it('[api:rename-structure] a route id that is not a UUID returns 422 at the parameter path, and extra body fields do not reach the core', async () => {
    const { app, renameSpace, renameFolder, renameList } = create();

    const space = await app.request(...patch(`${BASE}/spaces/nothing`, { name: 'x' }));
    const folder = await app.request(...patch(`${BASE}/folders/nothing`, { name: 'x' }));
    const list = await app.request(...patch(`${BASE}/lists/nothing`, { name: 'x' }));
    const extra = await app.request(...patch(URLS.list, { name: 'Backlog', spaceId: OTHER_WORKSPACE_ID, folderId: null, position: 'a0' }));

    expect((await issuesOf(space)).map((issue) => issue.path)).toEqual([['path', 'spaceId']]);
    expect((await issuesOf(folder)).map((issue) => issue.path)).toEqual([['path', 'folderId']]);
    expect((await issuesOf(list)).map((issue) => issue.path)).toEqual([['path', 'listId']]);
    expect(extra.status).toBe(200);
    expect(renameList.mock.calls[0]?.[2]).toEqual({ name: 'Backlog' });
    expect([renameSpace, renameFolder].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:rename-structure] an agent refused by the core comes out as 403 forbidden on the three routes', async () => {
    const refuse = () => Promise.reject(new DomainFailure(forbidden()));
    const { app } = create({ renameSpace: refuse, renameFolder: refuse, renameList: refuse });

    const responses = [
      await app.request(...patch(URLS.space, { name: 'x' })),
      await app.request(...patch(URLS.folder, { name: 'x' })),
      await app.request(...patch(URLS.list, { name: 'x' })),
    ];

    expect(responses.map((response) => response.status)).toEqual([403, 403, 403]);
    expect(ErrorResponse.parse(await responses[0]?.json()).error.code).toBe('forbidden');
  });

  it('[api:rename-structure] the core’s domain errors become the single response: a node that does not exist 404, a key from another request 409, an invalid name 422', async () => {
    const { app } = create({
      renameSpace: () => Promise.reject(new DomainFailure(notFound('space'))),
      renameFolder: () => Promise.reject(new DomainFailure(conflict('idempotency'))),
      renameList: () => Promise.reject(new DomainFailure({ kind: 'validation', issues: [{ path: ['name'], code: 'nul_character' }] })),
    });

    const space = await app.request(...patch(URLS.space, { name: 'x' }));
    const folder = await app.request(...patch(URLS.folder, { name: 'x' }));
    const list = await app.request(...patch(URLS.list, { name: 'x' }));

    expect(space.status).toBe(404);
    expect(ErrorResponse.parse(await space.json()).error.details).toEqual({ resource: 'space' });
    expect(folder.status).toBe(409);
    expect(ErrorResponse.parse(await folder.json()).error.details).toEqual({ reason: 'idempotency' });
    expect(await issuesOf(list)).toEqual([{ path: ['name'], code: 'nul_character' }]);
  });

  it('[api:rename-structure] a workspace the person is not a member of returns 404 on the three routes, without calling the core', async () => {
    const { app, renameSpace, renameFolder, renameList } = create();
    const stranger = `/workspaces/${OTHER_WORKSPACE_ID}`;

    const responses = [
      await app.request(...patch(`${stranger}/spaces/${SPACE_ID}`, { name: 'x' })),
      await app.request(...patch(`${stranger}/folders/${FOLDER_ID}`, { name: 'x' })),
      await app.request(...patch(`${stranger}/lists/${LIST_ID}`, { name: 'x' })),
    ];

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    expect([renameSpace, renameFolder, renameList].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:rename-structure] requires the person’s session and the Origin check: without credentials or with an outside Origin returns 403, an invalid token 401, a cookie with an allowed Origin 200', async () => {
    const { app, renameSpace } = create();
    const body = { name: 'Product' };

    const noCredential = await app.request(...patch(URLS.space, body, KEY));
    const evil = await app.request(...patch(URLS.space, body, { ...BEARER, ...KEY, Origin: 'http://evil.example' }));
    const invalid = await app.request(...patch(URLS.space, body, { Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY }));
    const cookie = await app.request(...patch(URLS.space, body, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([noCredential.status, evil.status, invalid.status, cookie.status]).toEqual([403, 403, 401, 200]);
    expect(renameSpace).toHaveBeenCalledOnce();
  });
});
