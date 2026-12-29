import {
  ErrorResponse,
  MoveDocResponse,
  MoveFolderResponse,
  MoveListResponse,
  ReorderSpaceResponse,
  conflict,
  forbidden,
  notFound,
  validation,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, OTHER_WORKSPACE_ID, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const SPACE_ID = '019a0000-0000-7000-8000-000000001010';
const OTHER_SPACE_ID = '019a0000-0000-7000-8000-000000001011';
const FOLDER_ID = '019a0000-0000-7000-8000-000000001020';
const SIBLING_ID = '019a0000-0000-7000-8000-000000001021';
const LIST_ID = '019a0000-0000-7000-8000-000000001030';
const DOC_ID = '019a0000-0000-7000-8000-000000001040';
const KEY = { 'Idempotency-Key': 'move-1' };

const SPACE = ReorderSpaceResponse.parse({ id: SPACE_ID });
const FOLDER = MoveFolderResponse.parse({ id: FOLDER_ID, spaceId: OTHER_SPACE_ID, parentFolderId: null });
const LIST = MoveListResponse.parse({ id: LIST_ID, spaceId: SPACE_ID, folderId: FOLDER_ID });
const DOC = MoveDocResponse.parse({ id: DOC_ID, ref: 'DOC-4', location: { kind: 'folder', id: FOLDER_ID } });

const URLS = {
  space: `${BASE}/spaces/${SPACE_ID}/reorder`,
  folder: `${BASE}/folders/${FOLDER_ID}/move`,
  list: `${BASE}/lists/${LIST_ID}/move`,
  doc: `${BASE}/docs/DOC-4/move`,
} as const;
const BODIES = {
  space: { beforeSpaceId: OTHER_SPACE_ID, afterSpaceId: null },
  folder: { spaceId: OTHER_SPACE_ID, parentFolderId: null, beforeFolderId: null, afterFolderId: SIBLING_ID, aiPolicyChange: { from: 'allowed', to: 'local_only' } },
  list: { spaceId: SPACE_ID, folderId: FOLDER_ID, beforeListId: null, afterListId: null },
  doc: { location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: null, afterDocId: DOC_ID },
} as const;

function post(url: string, body: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }];
}

function create(overrides: Partial<ApiCore> = {}) {
  const reorderSpace = vi.fn<ApiCore['reorderSpace']>(() => Promise.resolve({ response: SPACE, replayed: false }));
  const moveFolder = vi.fn<ApiCore['moveFolder']>(() => Promise.resolve({ response: FOLDER, replayed: false }));
  const moveList = vi.fn<ApiCore['moveList']>(() => Promise.resolve({ response: LIST, replayed: false }));
  const moveDoc = vi.fn<ApiCore['moveDoc']>(() => Promise.resolve({ response: DOC, replayed: false }));
  return { ...createTestApp({ core: { reorderSpace, moveFolder, moveList, moveDoc, ...overrides } }), reorderSpace, moveFolder, moveList, moveDoc };
}

const ALL = ['space', 'folder', 'list', 'doc'] as const;

describe('[api:move-structure] POST of reorder and move (unit, with the fake core)', () => {
  it('[api:move-structure] each route returns 200 with the compact response and passes the route id, the parsed body, the key and the session actor to the core', async () => {
    const { app, reorderSpace, moveFolder, moveList, moveDoc } = create();

    const responses = await Promise.all(ALL.map(async (kind) => app.request(...post(URLS[kind], BODIES[kind]))));

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
    expect(responses.map((response) => response.headers.get('Idempotency-Replayed'))).toEqual([null, null, null, null]);
    expect(ReorderSpaceResponse.parse(await responses[0]?.json())).toEqual(SPACE);
    expect(MoveFolderResponse.parse(await responses[1]?.json())).toEqual(FOLDER);
    expect(MoveListResponse.parse(await responses[2]?.json())).toEqual(LIST);
    expect(MoveDocResponse.parse(await responses[3]?.json())).toEqual(DOC);
    expect(reorderSpace.mock.calls[0]?.slice(1)).toEqual([SPACE_ID, BODIES.space, 'move-1']);
    expect(moveFolder.mock.calls[0]?.slice(1)).toEqual([FOLDER_ID, BODIES.folder, 'move-1']);
    expect(moveList.mock.calls[0]?.slice(1)).toEqual([LIST_ID, BODIES.list, 'move-1']);
    expect(moveDoc.mock.calls[0]?.slice(1)).toEqual(['DOC-4', BODIES.doc, 'move-1']);
    expect(moveDoc.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
  });

  it('[api:move-structure] repeating returns 200 with Idempotency-Replayed: true on the four routes', async () => {
    const { app } = create({
      reorderSpace: () => Promise.resolve({ response: SPACE, replayed: true }),
      moveFolder: () => Promise.resolve({ response: FOLDER, replayed: true }),
      moveList: () => Promise.resolve({ response: LIST, replayed: true }),
      moveDoc: () => Promise.resolve({ response: DOC, replayed: true }),
    });
    const responses = await Promise.all(ALL.map(async (kind) => app.request(...post(URLS[kind], BODIES[kind]))));
    expect(responses.map((response) => response.headers.get('Idempotency-Replayed'))).toEqual(['true', 'true', 'true', 'true']);
  });

  it('[api:move-structure] the neighbors are required and the policy only takes the two policies: 422 on the body path, without calling the core', async () => {
    const { app, moveFolder, moveList, moveDoc, reorderSpace } = create();

    const noNeighbor = await app.request(...post(URLS.space, { beforeSpaceId: null }));
    const badPolicy = await app.request(...post(URLS.folder, { ...BODIES.folder, aiPolicyChange: { from: 'allowed', to: 'cloud' } }));
    const noFolder = await app.request(...post(URLS.list, { spaceId: SPACE_ID, beforeListId: null, afterListId: null }));
    const badLocation = await app.request(...post(URLS.doc, { ...BODIES.doc, location: { kind: 'task', id: FOLDER_ID } }));
    const noKey = await app.request(...post(URLS.list, BODIES.list, BEARER));

    for (const response of [noNeighbor, badPolicy, noFolder, badLocation, noKey]) expect(response.status).toBe(422);
    expect(ErrorResponse.parse(await noNeighbor.json()).error.details?.issues?.map((issue) => issue.path)).toEqual([['body', 'afterSpaceId']]);
    expect(ErrorResponse.parse(await noKey.json()).error.details?.issues?.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect([reorderSpace, moveFolder, moveList, moveDoc].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('[api:move-structure] the agent refused by the core is 403, and the domain errors keep their path', async () => {
    const { app } = create({
      reorderSpace: () => Promise.reject(new DomainFailure(forbidden())),
      moveFolder: () => Promise.reject(new DomainFailure(validation([{ path: ['parentFolderId'], code: 'folder_cycle' }]))),
      moveList: () => Promise.reject(new DomainFailure(validation([{ path: ['folderId'], code: 'folder_outside_space' }]))),
      moveDoc: () => Promise.reject(new DomainFailure(validation([{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }]))),
    });
    const [space, folder, list, doc] = await Promise.all(ALL.map(async (kind) => app.request(...post(URLS[kind], BODIES[kind]))));

    expect(space?.status).toBe(403);
    expect([folder?.status, list?.status, doc?.status]).toEqual([422, 422, 422]);
    expect(ErrorResponse.parse(await folder?.json()).error.details?.issues).toEqual([{ path: ['parentFolderId'], code: 'folder_cycle' }]);
    expect(ErrorResponse.parse(await list?.json()).error.details?.issues).toEqual([{ path: ['folderId'], code: 'folder_outside_space' }]);
    expect(ErrorResponse.parse(await doc?.json()).error.details?.issues).toEqual([{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }]);
  });

  it('[api:move-structure] not_found is 404 with the resource, order and idempotency are 409 with the reason, and folder_too_deep is 422', async () => {
    const { app } = create({
      reorderSpace: () => Promise.reject(new DomainFailure(conflict('order'))),
      moveFolder: () => Promise.reject(new DomainFailure(validation([{ path: ['parentFolderId'], code: 'folder_too_deep' }]))),
      moveList: () => Promise.reject(new DomainFailure(notFound('list'))),
      moveDoc: () => Promise.reject(new DomainFailure(conflict('idempotency'))),
    });
    const [space, folder, list, doc] = await Promise.all(ALL.map(async (kind) => app.request(...post(URLS[kind], BODIES[kind]))));

    expect([space?.status, folder?.status, list?.status, doc?.status]).toEqual([409, 422, 404, 409]);
    expect(ErrorResponse.parse(await space?.json()).error.details).toEqual({ reason: 'order' });
    expect(ErrorResponse.parse(await folder?.json()).error.details?.issues).toEqual([{ path: ['parentFolderId'], code: 'folder_too_deep' }]);
    expect(ErrorResponse.parse(await list?.json()).error.details).toEqual({ resource: 'list' });
    expect(ErrorResponse.parse(await doc?.json()).error.details).toEqual({ reason: 'idempotency' });
  });

  it('[api:move-structure] without a session 401 (invalid token) or 403 (no credentials), and another workspace 404, without calling the core', async () => {
    const { app, moveList } = create();
    const invalid = await app.request(...post(URLS.list, BODIES.list, { Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY }));
    const none = await app.request(...post(URLS.list, BODIES.list, KEY));
    const stranger = await app.request(...post(`/workspaces/${OTHER_WORKSPACE_ID}/lists/${LIST_ID}/move`, BODIES.list));
    const cookieOnly = await app.request(...post(URLS.list, BODIES.list, { Cookie: `physalis_session=${TOKEN}`, ...KEY }));

    expect([invalid.status, none.status, stranger.status]).toEqual([401, 403, 404]);
    expect(cookieOnly.status).toBe(403);
    expect(moveList).not.toHaveBeenCalled();
  });
});
