import { ActorId, CreateFolderResponse, CreateListResponse, CreateSpaceResponse, ErrorResponse, HierarchyOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  createCoreFixture,
  listStatuses,
  openTestDb,
  seedSynthetic,
  structureActivity,
  structureSnapshot,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let client: ContractClient;
let aurora: SeededWorkspace;
let stranger: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  client = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const url = (workspaceId: string, resource: 'spaces' | 'folders' | 'lists') => `/workspaces/${workspaceId}/${resource}`;

async function hierarchyOf(workspaceId: string): Promise<HierarchyOutput> {
  return HierarchyOutput.parse(await (await client.get(`/workspaces/${workspaceId}/hierarchy`)).json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:create-structure] space, folder and list through the API', () => {
  it('[api:create-structure] creates a space, a folder in it and a list in the folder with 201, and the hierarchy shows them at the end of each level, with the three default statuses', async () => {
    const space = await client.post(url(aurora.id, 'spaces'), 'structure-space', { name: 'Operations' });
    expect(space.status).toBe(201);
    const spaceId = CreateSpaceResponse.parse(await space.json()).id;
    const folder = await client.post(url(aurora.id, 'folders'), 'structure-folder', { spaceId, name: 'Routines' });
    expect(folder.status).toBe(201);
    const folderId = CreateFolderResponse.parse(await folder.json()).id;
    const list = await client.post(url(aurora.id, 'lists'), 'structure-list', { spaceId, folderId, name: 'Weekly checklist' });
    expect(list.status).toBe(201);
    const listId = CreateListResponse.parse(await list.json()).id;

    const { spaces } = await hierarchyOf(aurora.id);
    expect(spaces.at(-1)).toMatchObject({ id: spaceId, name: 'Operations', lists: [], folders: [{ id: folderId, name: 'Routines', folders: [], lists: [{ id: listId, name: 'Weekly checklist', openCount: 0 }] }] });
    expect(spaces).toHaveLength(aurora.spaceIds.length + 1);
    expect((await listStatuses(testDb.db, aurora.id, listId)).map((status) => status.group)).toEqual(['not_started', 'active', 'closed']);
  });

  it('[api:create-structure] a list without a folder stays directly in the space, and folder null is the same as an absent one', async () => {
    const [spaceId] = aurora.spaceIds;

    const absent = CreateListResponse.parse(await (await client.post(url(aurora.id, 'lists'), 'list-without-folder-1', { spaceId, name: 'Direct in the space' })).json());
    const nulled = CreateListResponse.parse(await (await client.post(url(aurora.id, 'lists'), 'list-without-folder-2', { spaceId, folderId: null, name: 'Also direct' })).json());

    const space = (await hierarchyOf(aurora.id)).spaces.find((candidate) => candidate.id === spaceId);
    expect(space?.lists.slice(-2).map((list) => list.id)).toEqual([absent.id, nulled.id]);
  });

  it('[api:create-structure] repeating the request returns 200 with Idempotency-Replayed and the same id, without creating another item or another activity', async () => {
    const first = await client.post(url(aurora.id, 'spaces'), 'structure-repeat', { name: 'Repeated space' });
    const before = await structureSnapshot(testDb.db, aurora.id);

    const replay = await client.post(url(aurora.id, 'spaces'), 'structure-repeat', { name: 'Repeated space' });

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await replay.json()).toEqual(await first.json());
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:create-structure] the same key with another request returns 409 idempotency, and nothing is written', async () => {
    await client.post(url(aurora.id, 'spaces'), 'structure-diverging', { name: 'First name' });
    const before = await structureSnapshot(testDb.db, aurora.id);

    const response = await client.post(url(aurora.id, 'spaces'), 'structure-diverging', { name: 'Another name' });

    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'idempotency' });
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:create-structure] a folder from another space returns 422 at folderId, and a space from another workspace returns 404, without writing anything', async () => {
    const [, secondSpace] = aurora.spaceIds;
    const before = await structureSnapshot(testDb.db, aurora.id);

    const outside = await client.post(url(aurora.id, 'lists'), 'list-folder-outside', { spaceId: secondSpace, folderId: aurora.folderId, name: 'Outside' });
    const foreignSpace = await client.post(url(aurora.id, 'folders'), 'folder-foreign-space', { spaceId: stranger.spaceId, name: 'Unrelated' });
    const foreignList = await client.post(url(aurora.id, 'lists'), 'list-foreign-space', { spaceId: stranger.spaceId, name: 'Unrelated' });

    expect(outside.status).toBe(422);
    expect((await errorOf(outside)).details).toEqual({ issues: [{ path: ['folderId'], code: 'folder_outside_space' }] });
    expect([foreignSpace.status, foreignList.status]).toEqual([404, 404]);
    expect((await errorOf(foreignSpace)).details).toEqual({ resource: 'space' });
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:create-structure] the response’s trace_id and the person’s actor are recorded in the creation activity', async () => {
    const response = await client.post(url(aurora.id, 'spaces'), 'structure-trail', { name: 'Space with trail' });

    const last = (await structureActivity(testDb.db, aurora.id)).at(-1);
    expect(last).toMatchObject({ operation: 'create_space', actorId: aurora.userActorId, traceId: response.headers.get('X-Trace-Id') });
  });

  it('[api:create-structure] a workspace the person is not a member of returns 404 on the three routes, and nothing is written to it', async () => {
    const before = await structureSnapshot(testDb.db, stranger.workspaceId);

    const responses = [
      await client.post(url(stranger.workspaceId, 'spaces'), 'foreign-1', { name: 'x' }),
      await client.post(url(stranger.workspaceId, 'folders'), 'foreign-2', { spaceId: stranger.spaceId, name: 'x' }),
      await client.post(url(stranger.workspaceId, 'lists'), 'foreign-3', { spaceId: stranger.spaceId, name: 'x' }),
    ];

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    expect(await structureSnapshot(testDb.db, stranger.workspaceId)).toEqual(before);
  });
});

describe('[api:subfolders] folders inside folders through the API', () => {
  it('[api:subfolders] creates a folder inside a folder down to the fourth level with 201, the hierarchy nests them and the fifth is 422 folder_too_deep', async () => {
    const [spaceId] = aurora.spaceIds;
    let parentFolderId: string | null = null;
    const ids: string[] = [];
    for (const level of [1, 2, 3, 4]) {
      const response = await client.post(url(aurora.id, 'folders'), `subfolder-${String(level)}`, { spaceId, parentFolderId, name: `Level ${String(level)}` });
      expect(response.status).toBe(201);
      const created: string = CreateFolderResponse.parse(await response.json()).id;
      ids.push(created);
      parentFolderId = created;
    }
    const list = CreateListResponse.parse(await (await client.post(url(aurora.id, 'lists'), 'subfolder-list', { spaceId, folderId: parentFolderId, name: 'At the bottom' })).json());

    const space = (await hierarchyOf(aurora.id)).spaces.find((candidate) => candidate.id === spaceId);
    const top = space?.folders.find((folder) => folder.id === ids[0]);
    const bottom = top?.folders[0]?.folders[0]?.folders[0];
    expect(top?.folders.map((folder) => folder.id)).toEqual([ids[1]]);
    expect(bottom).toMatchObject({ id: ids[3], name: 'Level 4', folders: [], lists: [{ id: list.id, name: 'At the bottom' }] });

    const before = await structureSnapshot(testDb.db, aurora.id);
    const tooDeep = await client.post(url(aurora.id, 'folders'), 'subfolder-5', { spaceId, parentFolderId, name: 'Level 5' });
    expect(tooDeep.status).toBe(422);
    expect(await errorOf(tooDeep)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentFolderId'], code: 'folder_too_deep' }] } });
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:subfolders] a parent in another space is 422 folder_outside_space, and a parent of another workspace is 404', async () => {
    const [spaceId, otherSpaceId] = aurora.spaceIds;
    const parent = CreateFolderResponse.parse(await (await client.post(url(aurora.id, 'folders'), 'subfolder-parent', { spaceId, name: 'Parent' })).json());

    const outside = await client.post(url(aurora.id, 'folders'), 'subfolder-outside', { spaceId: otherSpaceId, parentFolderId: parent.id, name: 'Outside' });
    expect(outside.status).toBe(422);
    expect(await errorOf(outside)).toMatchObject({ details: { issues: [{ path: ['parentFolderId'], code: 'folder_outside_space' }] } });
    const strangerFolder = (await createCore(testDb.db).createFolder(stranger.ctx, { spaceId: stranger.spaceId, name: 'Folder of another' }, 'folder-foreign')).response;
    const foreign = await client.post(url(aurora.id, 'folders'), 'subfolder-foreign', { spaceId, parentFolderId: strangerFolder.id, name: 'Unrelated' });
    expect(foreign.status).toBe(404);
  });

  it('[api:subfolders] the agent through the REST route is 403 even with the parent, and nothing is written', async () => {
    const [spaceId] = aurora.spaceIds;
    const parent = CreateFolderResponse.parse(await (await client.post(url(aurora.id, 'folders'), 'subfolder-parent-agent', { spaceId, name: 'Parent from the agent' })).json());
    const core = createCore(testDb.db);
    const asAgent = createContractApp({ ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) }, clock);
    const agentClient = createClient(asAgent, await loginOverHttp(asAgent, 'dev@physalis.local', TEST_USER_PASSWORD));
    const before = await structureSnapshot(testDb.db, aurora.id);

    const refused = await agentClient.post(url(aurora.id, 'folders'), 'subfolder-agent', { spaceId, parentFolderId: parent.id, name: 'By the agent' });
    expect(refused.status).toBe(403);
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});
