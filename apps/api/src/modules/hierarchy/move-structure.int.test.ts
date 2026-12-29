import { ErrorResponse, HierarchyOutput, MoveDocResponse, MoveFolderResponse, MoveListResponse, ReorderSpaceResponse, type HierarchyFolder } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-30T12:00:00.000Z'));

let testDb: TestDb;
let app: ContractApp;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspace: { id: string } = aurora) => `/workspaces/${workspace.id}`;
const key = () => randomUUID();

async function created(response: Response): Promise<string> {
  expect(response.status).toBe(201);
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('id' in body) || typeof body.id !== 'string') throw new Error('no id in the response');
  return body.id;
}

const space = async (name: string) => created(await api.post(`${base()}/spaces`, key(), { name }));
const folder = async (spaceId: string, parentFolderId: string | null, name: string) => created(await api.post(`${base()}/folders`, key(), { spaceId, parentFolderId, name }));
const list = async (spaceId: string, folderId: string | null, name: string) => created(await api.post(`${base()}/lists`, key(), { spaceId, folderId, name }));
const doc = async (location: { kind: string; id: string }, title: string) => created(await api.post(`${base()}/docs`, key(), { title, location }));

async function setPolicy(spaceId: string, aiPolicy: 'allowed' | 'local_only') {
  expect((await api.put(`${base()}/spaces/${spaceId}/ai-policy`, key(), { aiPolicy })).status).toBe(200);
}

async function hierarchy() {
  return HierarchyOutput.parse(await (await api.get(`${base()}/hierarchy`)).json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const moveFolder = (id: string, body: Record<string, unknown>, k = key()) => api.post(`${base()}/folders/${id}/move`, k, { beforeFolderId: null, afterFolderId: null, ...body });
const moveList = (id: string, body: Record<string, unknown>, k = key()) => api.post(`${base()}/lists/${id}/move`, k, { beforeListId: null, afterListId: null, ...body });
const moveDoc = (id: string, body: Record<string, unknown>, k = key()) => api.post(`${base()}/docs/${id}/move`, k, { beforeDocId: null, afterDocId: null, ...body });
const reorderSpace = (id: string, body: Record<string, unknown>, k = key()) => api.post(`${base()}/spaces/${id}/reorder`, k, body);

const folderNames = (folders: readonly HierarchyFolder[]): unknown => folders.map((entry) => [entry.name, folderNames(entry.folders), entry.lists.map((item) => item.name)]);

describe('[api:move-structure] the four move routes against Postgres', () => {
  it('[api:move-structure] each route moves with 200 and the compact response, and the repeat answers Idempotency-Replayed: true', async () => {
    const s1 = await space('Move A');
    const s2 = await space('Move B');
    const f1 = await folder(s1, null, 'Folder');
    const l1 = await list(s1, null, 'List');
    const d1 = await doc({ kind: 'space', id: s1 }, 'Doc');

    const folderKey = key();
    const movedFolder = await moveFolder(f1, { spaceId: s2, parentFolderId: null }, folderKey);
    expect(movedFolder.status).toBe(200);
    expect(MoveFolderResponse.parse(await movedFolder.json())).toEqual({ id: f1, spaceId: s2, parentFolderId: null });
    const replay = await moveFolder(f1, { spaceId: s2, parentFolderId: null }, folderKey);
    expect([replay.status, replay.headers.get('Idempotency-Replayed')]).toEqual([200, 'true']);

    const movedList = await moveList(l1, { spaceId: s2, folderId: f1 });
    expect(MoveListResponse.parse(await movedList.json())).toEqual({ id: l1, spaceId: s2, folderId: f1 });
    const movedDoc = await moveDoc(d1, { location: { kind: 'list', id: l1 } });
    const docResponse = MoveDocResponse.parse(await movedDoc.json());
    expect(docResponse).toMatchObject({ id: d1, location: { kind: 'list', id: l1 } });
    expect((await moveDoc(docResponse.ref, { location: { kind: 'folder', id: f1 } })).status).toBe(200);
    const reordered = await reorderSpace(s2, { beforeSpaceId: null, afterSpaceId: s1 });
    expect(ReorderSpaceResponse.parse(await reordered.json())).toEqual({ id: s2 });
    const ids = (await hierarchy()).spaces.map((entry): string => entry.id);
    expect(ids.indexOf(s2)).toBeLessThan(ids.indexOf(s1));
  });

  it('[api:move-structure] 404, 409 order and 422 with each code on its path; a bad Origin 403 and an invalid token 401', async () => {
    const s1 = await space('Refusals A');
    const local = await space('Refusals local only');
    await setPolicy(local, 'local_only');
    const f1 = await folder(s1, null, 'F1');
    const f2 = await folder(s1, f1, 'F2');
    const otherSpaceFolder = await folder(local, null, 'Of the other one');
    const l1 = await list(s1, null, 'L1');

    const missing = await moveList(randomUUID(), { spaceId: s1, folderId: null });
    expect([missing.status, (await errorOf(missing)).details]).toEqual([404, { resource: 'list' }]);
    const order = await moveList(l1, { spaceId: s1, folderId: null, beforeListId: l1 });
    expect([order.status, (await errorOf(order)).details]).toEqual([409, { reason: 'order' }]);
    const cases = [
      [await moveFolder(f1, { spaceId: s1, parentFolderId: f2 }), ['parentFolderId'], 'folder_cycle'],
      [await moveFolder(f2, { spaceId: s1, parentFolderId: otherSpaceFolder }), ['parentFolderId'], 'folder_outside_space'],
      [await moveList(l1, { spaceId: s1, folderId: otherSpaceFolder }), ['folderId'], 'folder_outside_space'],
      [await moveList(l1, { spaceId: local, folderId: null }), ['aiPolicyChange'], 'ai_policy_change_unconfirmed'],
    ] as const;
    for (const [response, path, code] of cases) {
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details?.issues).toEqual([{ path: [...path], code }]);
    }
    const deep1 = await folder(s1, null, 'Deep 1');
    const deep2 = await folder(s1, deep1, 'Deep 2');
    const deep3 = await folder(s1, deep2, 'Deep 3');
    const tooDeep = await moveFolder(f1, { spaceId: s1, parentFolderId: deep3 });
    expect((await errorOf(tooDeep)).details?.issues).toEqual([{ path: ['parentFolderId'], code: 'folder_too_deep' }]);

    const forbidden = await app.request(`${base()}/lists/${l1}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'physalis_session=x', Origin: 'http://evil.example', 'Idempotency-Key': key() },
      body: JSON.stringify({ spaceId: s1, folderId: null, beforeListId: null, afterListId: null }),
    });
    expect(forbidden.status).toBe(403);
    const unauthenticated = await app.request(`${base()}/lists/${l1}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${'X'.repeat(43)}`, 'Idempotency-Key': key() },
      body: JSON.stringify({ spaceId: s1, folderId: null, beforeListId: null, afterListId: null }),
    });
    expect(unauthenticated.status).toBe(401);
  });

  it('[api:move-structure] another workspace is 404 and moves nothing, also with a destination of the other workspace', async () => {
    const s1 = await space('Isolated');
    const l1 = await list(s1, null, 'List isolated');
    const [breezeSpace] = breeze.spaceIds;
    const viaOther = await api.post(`${base(breeze)}/lists/${l1}/move`, key(), { spaceId: breezeSpace, folderId: null, beforeListId: null, afterListId: null });
    expect(viaOther.status).toBe(404);
    const toOther = await moveList(l1, { spaceId: breezeSpace, folderId: null });
    expect([toOther.status, (await errorOf(toOther)).details]).toEqual([404, { resource: 'space' }]);
    const home = (await hierarchy()).spaces.find((entry) => entry.id === s1);
    expect(home?.lists.map((item) => item.id)).toEqual([l1]);
  });
});

describe('[api:move-structure-acceptance] the acceptance criterion of the part 2 of TASK-15, over HTTP', () => {
  it('[api:move-structure-acceptance] a folder with a subfolder and a list goes from the cloud to a "Local only" space: 422 without confirmation, 200 with it, and the move back restores the order', async () => {
    const cloud = await space('Cloud');
    const local = await space('Local only');
    await setPolicy(local, 'local_only');
    const moved = await folder(cloud, null, 'Clients');
    const sub = await folder(cloud, moved, 'Active');
    await list(cloud, sub, 'Deliveries');
    const sibling = await folder(cloud, null, 'Sibling');

    const unconfirmed = await moveFolder(moved, { spaceId: local, parentFolderId: null });
    expect(unconfirmed.status).toBe(422);
    expect((await errorOf(unconfirmed)).details?.issues).toEqual([{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }]);
    expect(folderNames((await hierarchy()).spaces.find((entry) => entry.id === cloud)?.folders ?? [])).toEqual([
      ['Clients', [['Active', [], ['Deliveries']]], []],
      ['Sibling', [], []],
    ]);

    const confirmed = await moveFolder(moved, { spaceId: local, parentFolderId: null, aiPolicyChange: { from: 'allowed', to: 'local_only' } });
    expect(confirmed.status).toBe(200);
    let tree = await hierarchy();
    expect(folderNames(tree.spaces.find((entry) => entry.id === local)?.folders ?? [])).toEqual([['Clients', [['Active', [], ['Deliveries']]], []]]);
    expect(folderNames(tree.spaces.find((entry) => entry.id === cloud)?.folders ?? [])).toEqual([['Sibling', [], []]]);

    const back = await moveFolder(moved, { spaceId: cloud, parentFolderId: null, afterFolderId: sibling, aiPolicyChange: { from: 'local_only', to: 'allowed' } });
    expect(back.status).toBe(200);
    tree = await hierarchy();
    expect(folderNames(tree.spaces.find((entry) => entry.id === cloud)?.folders ?? [])).toEqual([
      ['Clients', [['Active', [], ['Deliveries']]], []],
      ['Sibling', [], []],
    ]);
  });

  it('[api:move-structure-acceptance] two spaces reordered stay in the new order, and a list dragged into a folder and a doc to another list stay after a new read', async () => {
    const first = await space('First');
    const second = await space('Second');
    expect((await reorderSpace(second, { beforeSpaceId: null, afterSpaceId: first })).status).toBe(200);
    let ids = (await hierarchy()).spaces.map((entry): string => entry.id);
    expect(ids.indexOf(second)).toBe(ids.indexOf(first) - 1);

    const target = await folder(first, null, 'Destination');
    const dragged = await list(first, null, 'Dragged');
    const other = await list(first, null, 'Other');
    const movedDoc = await doc({ kind: 'list', id: other }, 'Dragged doc');
    expect((await moveList(dragged, { spaceId: first, folderId: target })).status).toBe(200);
    const destination = await list(first, target, 'Receives the doc');
    expect((await moveDoc(movedDoc, { location: { kind: 'list', id: destination } })).status).toBe(200);

    const tree = await hierarchy();
    ids = tree.spaces.map((entry): string => entry.id);
    expect(ids.indexOf(second)).toBe(ids.indexOf(first) - 1);
    const home = tree.spaces.find((entry) => entry.id === first);
    const targetNode = home?.folders.find((entry) => entry.id === target);
    expect(targetNode?.lists.map((item) => item.name)).toEqual(['Dragged', 'Receives the doc']);
    expect(targetNode?.lists[1]?.docs.map((item) => item.title)).toEqual(['Dragged doc']);
    expect(home?.lists.find((item) => item.id === other)?.docs).toEqual([]);
  });
});
