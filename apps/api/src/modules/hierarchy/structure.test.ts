import { CreateFolderResponse, CreateListResponse, CreateSpaceResponse, ErrorResponse, conflict, notFound, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, OTHER_WORKSPACE_ID, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const KEY = { 'Idempotency-Key': 'key-1' };
const SPACE_ID = '019a0000-0000-7000-8000-000000001010';
const FOLDER_ID = '019a0000-0000-7000-8000-000000001020';
const LIST_ID = '019a0000-0000-7000-8000-000000001030';

function create(overrides: Partial<Core> = {}) {
  const createSpace = vi.fn<Core['createSpace']>(() => Promise.resolve({ response: { id: CreateSpaceResponse.shape.id.parse(SPACE_ID) }, replayed: false }));
  const createFolder = vi.fn<Core['createFolder']>(() => Promise.resolve({ response: { id: CreateFolderResponse.shape.id.parse(FOLDER_ID) }, replayed: false }));
  const createList = vi.fn<Core['createList']>(() => Promise.resolve({ response: { id: CreateListResponse.shape.id.parse(LIST_ID) }, replayed: false }));
  return { ...createTestApp({ core: { createSpace, createFolder, createList, ...overrides } }), createSpace, createFolder, createList };
}

describe('structure: spaces, folders and lists', () => {
  it('creating a space returns 201 with the id, without the replay header, and passes the trimmed name, the key and the session actor to the core', async () => {
    const { app, createSpace } = create();

    const response = await app.request(`${BASE}/spaces`, jsonInit({ name: '  Marketing  ' }, { ...BEARER, ...KEY }));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(await response.json()).toEqual({ id: SPACE_ID });
    expect(createSpace).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, { name: 'Marketing' }, 'key-1');
  });

  it('repeating the creation of a space returns 200 with Idempotency-Replayed: true and the same id', async () => {
    const { app } = create({ createSpace: () => Promise.resolve({ response: { id: CreateSpaceResponse.shape.id.parse(SPACE_ID) }, replayed: true }) });

    const response = await app.request(`${BASE}/spaces`, jsonInit({ name: 'Marketing' }, { ...BEARER, ...KEY }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await response.json()).toEqual({ id: SPACE_ID });
  });

  it('creating a folder returns 201 with the id and passes the space and the name to the core; repeating returns 200 with Idempotency-Replayed', async () => {
    const { app, createFolder } = create();

    const first = await app.request(`${BASE}/folders`, jsonInit({ spaceId: SPACE_ID, name: 'Campaigns' }, { ...BEARER, ...KEY }));
    expect(first.status).toBe(201);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(await first.json()).toEqual({ id: FOLDER_ID });
    expect(createFolder.mock.calls[0]?.[1]).toEqual({ spaceId: SPACE_ID, name: 'Campaigns' });

    const { app: again } = create({ createFolder: () => Promise.resolve({ response: { id: CreateFolderResponse.shape.id.parse(FOLDER_ID) }, replayed: true }) });
    const replay = await again.request(`${BASE}/folders`, jsonInit({ spaceId: SPACE_ID, name: 'Campaigns' }, { ...BEARER, ...KEY }));
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('creating a list returns 201 with the id; the folder is optional and repeating returns 200 with Idempotency-Replayed', async () => {
    const { app, createList } = create();

    const inSpace = await app.request(`${BASE}/lists`, jsonInit({ spaceId: SPACE_ID, name: 'Backlog' }, { ...BEARER, ...KEY }));
    const inFolder = await app.request(`${BASE}/lists`, jsonInit({ spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'Sprint' }, { ...BEARER, ...KEY }));

    expect([inSpace.status, inFolder.status]).toEqual([201, 201]);
    expect(await inSpace.json()).toEqual({ id: LIST_ID });
    expect(createList.mock.calls.map((call) => call[1])).toEqual([
      { spaceId: SPACE_ID, name: 'Backlog' },
      { spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'Sprint' },
    ]);

    const { app: again } = create({ createList: () => Promise.resolve({ response: { id: CreateListResponse.shape.id.parse(LIST_ID) }, replayed: true }) });
    const replay = await again.request(`${BASE}/lists`, jsonInit({ spaceId: SPACE_ID, name: 'Backlog' }, { ...BEARER, ...KEY }));
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('the three writes require Idempotency-Key and check the body, with 422 at the field path and without calling the core', async () => {
    const { app, createSpace, createFolder, createList } = create();

    const noKey = await app.request(`${BASE}/spaces`, jsonInit({ name: 'x' }, BEARER));
    const badSpace = await app.request(`${BASE}/spaces`, jsonInit({ name: '   ' }, { ...BEARER, ...KEY }));
    const badFolder = await app.request(`${BASE}/folders`, jsonInit({ spaceId: 'nothing', name: 'x' }, { ...BEARER, ...KEY }));
    const badList = await app.request(`${BASE}/lists`, jsonInit({ spaceId: SPACE_ID, folderId: 'nothing', name: 'x' }, { ...BEARER, ...KEY }));

    const issues = async (response: Response) => ErrorResponse.parse(await response.json()).error.details?.issues;
    expect(await issues(noKey)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(await issues(badSpace)).toEqual([{ path: ['body', 'name'], code: 'too_small' }]);
    expect(await issues(badFolder)).toEqual([{ path: ['body', 'spaceId'], code: 'invalid_format' }]);
    expect(await issues(badList)).toEqual([{ path: ['body', 'folderId'], code: 'invalid_format' }]);
    expect([createSpace, createFolder, createList].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('the core’s domain errors become the single response: a folder outside the space 422, a space from another workspace 404, a key from another request 409', async () => {
    const { app } = create({
      createFolder: () => Promise.reject(new DomainFailure(notFound('space'))),
      createList: () => Promise.reject(new DomainFailure(validation([{ path: ['folderId'], code: 'folder_outside_space' }]))),
      createSpace: () => Promise.reject(new DomainFailure(conflict('idempotency'))),
    });

    const folder = await app.request(`${BASE}/folders`, jsonInit({ spaceId: SPACE_ID, name: 'x' }, { ...BEARER, ...KEY }));
    const list = await app.request(`${BASE}/lists`, jsonInit({ spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'x' }, { ...BEARER, ...KEY }));
    const space = await app.request(`${BASE}/spaces`, jsonInit({ name: 'x' }, { ...BEARER, ...KEY }));

    expect(folder.status).toBe(404);
    expect(ErrorResponse.parse(await folder.json()).error.details).toEqual({ resource: 'space' });
    expect(list.status).toBe(422);
    expect(ErrorResponse.parse(await list.json()).error.details).toEqual({ issues: [{ path: ['folderId'], code: 'folder_outside_space' }] });
    expect(space.status).toBe(409);
    expect(ErrorResponse.parse(await space.json()).error.details).toEqual({ reason: 'idempotency' });
  });

  it('a workspace the person is not a member of returns 404 on the three writes, without calling the core', async () => {
    const { app, createSpace, createFolder, createList } = create();
    const stranger = `/workspaces/${OTHER_WORKSPACE_ID}`;

    const responses = [
      await app.request(`${stranger}/spaces`, jsonInit({ name: 'x' }, { ...BEARER, ...KEY })),
      await app.request(`${stranger}/folders`, jsonInit({ spaceId: SPACE_ID, name: 'x' }, { ...BEARER, ...KEY })),
      await app.request(`${stranger}/lists`, jsonInit({ spaceId: SPACE_ID, name: 'x' }, { ...BEARER, ...KEY })),
    ];

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    expect([createSpace, createFolder, createList].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('the structure writes require the person’s session', async () => {
    const { app, createSpace } = create();

    const noSession = await app.request(`${BASE}/spaces`, jsonInit({ name: 'x' }, { ...KEY, Authorization: `Bearer ${'X'.repeat(43)}` }));

    expect(noSession.status).toBe(401);
    expect(createSpace).not.toHaveBeenCalled();
  });
});
