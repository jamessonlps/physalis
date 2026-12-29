import { DeleteStatusResponse, ErrorResponse, HierarchyOutput, ListStatus, ListStatusesOutput, ReplaceStatusesResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type CoreFixture, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { databaseFingerprint } from '../../../test-kit/db-fingerprint.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-21T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let stranger: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  const app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const statusesOf = (workspaceId: string, listId: string) => `/workspaces/${workspaceId}/lists/${listId}/statuses`;

function listOf(workspace: SeededWorkspace, index: number) {
  const list = workspace.lists[index];
  if (list === undefined) throw new Error('seed without a list');
  return list;
}

async function notFoundOf(response: Response): Promise<unknown> {
  expect(response.status).toBe(404);
  return ErrorResponse.parse(await response.json()).error.details;
}

describe('[api:status-isolation] statuses over HTTP do not cross workspaces', () => {
  it('[api:status-isolation] create, list, move between groups, reorder, delete with a target and replace, end to end', async () => {
    const list = listOf(aurora, 0);
    const base = statusesOf(aurora.id, list.id);
    await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'Script of the episode', statusId: list.statusIds.active });

    const created = await api.post(base, 'status-create', { name: ' Recording ', color: 'orange', group: 'active' });
    expect(created.status).toBe(201);
    const recording = ListStatus.parse(await created.json());
    expect(recording).toMatchObject({ name: 'Recording', color: 'orange', group: 'active', isDefault: false });

    const usage = async () => new Map(ListStatusesOutput.parse(await (await api.get(base)).json()).items.map((status): [string, number] => [status.id, status.taskCount + status.archivedCount]));
    const inActive = (await usage()).get(list.statusIds.active) ?? 0;
    expect(inActive).toBeGreaterThanOrEqual(1);
    expect((await api.post(`${base}/${recording.id}/reorder`, 'status-order', { beforeStatusId: null, afterStatusId: list.statusIds.active })).status).toBe(200);
    expect((await api.patch(`${base}/${recording.id}`, 'status-color', { color: 'red' })).status).toBe(200);

    const deleted = await api.delete(`${base}/${list.statusIds.active}?targetStatusId=${recording.id}`, 'status-delete');
    expect(DeleteStatusResponse.parse(await deleted.json())).toEqual({ id: list.statusIds.active, movedCount: inActive });
    const hierarchy = HierarchyOutput.parse(await (await api.get(`/workspaces/${aurora.id}/hierarchy`)).json());
    const inHierarchy = hierarchy.spaces.flatMap((space) => [...space.lists, ...space.folders.flatMap((folder) => folder.lists)]).find((candidate) => candidate.id === list.id);
    expect(inHierarchy?.statuses.find((status) => status.id === recording.id)).toEqual({ id: recording.id, name: 'Recording', color: 'red', group: 'active', isDefault: true });

    const before = await usage();
    const leaving = (before.get(list.statusIds.notStarted) ?? 0) + (before.get(list.statusIds.closed) ?? 0);
    const replaced = await api.put(base, 'status-model', { source: { kind: 'template', templateId: 'video' } });
    expect(replaced.status).toBe(200);
    const body = ReplaceStatusesResponse.parse(await replaced.json());
    expect(body.movedCount).toBe(leaving);
    expect(body.items.map((status) => status.name)).toEqual(['Idea', 'Script', 'Recording', 'Editing', 'Review', 'Scheduled', 'Published']);
    expect(body.items.find((status) => status.name === 'Recording')).toMatchObject({ id: recording.id, color: 'orange' });
    const after = await usage();
    expect(after.get(recording.id)).toBe(inActive);
  });

  it('[api:status-isolation] the list, the status, the target and the source list of another workspace (someone else’s or the person’s own) return 404, without writing anything', async () => {
    const mine = listOf(aurora, 1);
    const base = statusesOf(aurora.id, mine.id);
    const sibling = listOf(breeze, 0);
    const before = await databaseFingerprint(testDb.db.$client);

    const cases: [string, () => Promise<Response>, unknown][] = [
      ['foreign list on the path', () => api.get(statusesOf(aurora.id, stranger.listId)), { resource: 'list' }],
      ['list from Breeze on the path of Aurora', () => api.post(statusesOf(aurora.id, sibling.id), randomUUID(), { name: 'Intruder', color: 'gray', group: 'active' }), { resource: 'list' }],
      ['foreign workspace', () => api.get(statusesOf(stranger.workspaceId, stranger.listId)), { resource: 'workspace' }],
      ['foreign status', () => api.patch(`${base}/${stranger.statusIds.active}`, randomUUID(), { name: 'Intruder' }), { resource: 'status' }],
      ['status from Breeze', () => api.post(`${base}/${sibling.statusIds.active}/reorder`, randomUUID(), { beforeStatusId: null, afterStatusId: null }), { resource: 'status' }],
      ['status from Breeze when deleting', () => api.delete(`${base}/${sibling.statusIds.active}`, randomUUID()), { resource: 'status' }],
      ['foreign destination', () => api.delete(`${base}/${mine.statusIds.active}?targetStatusId=${stranger.statusIds.closed}`, randomUUID()), { resource: 'status' }],
      ['destination from Breeze', () => api.delete(`${base}/${mine.statusIds.active}?targetStatusId=${sibling.statusIds.closed}`, randomUUID()), { resource: 'status' }],
      ['foreign source', () => api.put(base, randomUUID(), { source: { kind: 'list', listId: stranger.listId } }), { resource: 'list' }],
      ['source from Breeze', () => api.put(base, randomUUID(), { source: { kind: 'list', listId: sibling.id } }), { resource: 'list' }],
    ];
    for (const [what, send, details] of cases) expect(await notFoundOf(await send()), what).toEqual(details);
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
  });
});
