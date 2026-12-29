import {
  ActivityEntry,
  ErrorResponse,
  HierarchyOutput,
  ListTaskActivityOutput,
  ListTasksOutput,
  RenameFolderResponse,
  RenameListResponse,
  RenameSpaceResponse,
  TaskOutput,
  UpdateTaskInput,
} from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  createCoreFixture,
  grantAgentSession,
  openTestDb,
  seedSynthetic,
  structureSnapshot,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let stranger: CoreFixture;
let core: ReturnType<typeof createCore>;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  const app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspace: { id: string }) => `/workspaces/${workspace.id}`;

async function hierarchyOf(workspace: { id: string }): Promise<HierarchyOutput> {
  return HierarchyOutput.parse(await (await api.get(`${base(workspace)}/hierarchy`)).json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function renameActivity(workspaceId: string) {
  const result = await testDb.pool.query<{ operation: string; actor_id: string; trace_id: string | null; before: { name: string }; after: { name: string } }>(
    `SELECT operation, actor_id, trace_id, before, after FROM activity WHERE workspace_id = $1 AND operation LIKE 'rename_%' ORDER BY created_at, id`,
    [workspaceId],
  );
  return result.rows;
}

describe('[api:real-rename] PATCH of space, folder and list against Postgres', () => {
  it('[api:real-rename] renames the three nodes with 200 and the node in the response, and the hierarchy shows the new names in the same place', async () => {
    const [spaceId] = aurora.spaceIds;
    const list = aurora.lists.find((candidate) => candidate.folderId !== null);
    if (list === undefined) throw new Error('seed without what the test needs');
    const order = (await hierarchyOf(aurora)).spaces.map((space) => space.id);

    const space = await api.patch(`${base(aurora)}/spaces/${spaceId}`, 'rename-space', { name: '  Marketing Studio ' });
    const folder = await api.patch(`${base(aurora)}/folders/${aurora.folderId}`, 'rename-folder', { name: 'Campaigns 2027' });
    const renamed = await api.patch(`${base(aurora)}/lists/${list.id}`, 'rename-list', { name: 'January sprint' });

    expect([space.status, folder.status, renamed.status]).toEqual([200, 200, 200]);
    expect([space.headers.get('Idempotency-Replayed'), folder.headers.get('Idempotency-Replayed'), renamed.headers.get('Idempotency-Replayed')]).toEqual([null, null, null]);
    expect(RenameSpaceResponse.parse(await space.json())).toEqual({ id: spaceId, name: 'Marketing Studio' });
    expect(RenameFolderResponse.parse(await folder.json())).toEqual({ id: aurora.folderId, spaceId, name: 'Campaigns 2027' });
    expect(RenameListResponse.parse(await renamed.json())).toEqual({ id: list.id, spaceId, folderId: aurora.folderId, name: 'January sprint' });
    const { spaces } = await hierarchyOf(aurora);
    expect(spaces.map((candidate) => candidate.id)).toEqual(order);
    const first = spaces.find((candidate) => candidate.id === spaceId);
    expect(first?.name).toBe('Marketing Studio');
    expect(first?.folders.find((candidate) => candidate.id === aurora.folderId)?.name).toBe('Campaigns 2027');
    expect(first?.folders.flatMap((candidate) => candidate.lists).find((candidate) => candidate.id === list.id)?.name).toBe('January sprint');
  });

  it('[api:real-rename] the activity keeps the name before and after, the session’s person and the response’s trace_id', async () => {
    const [, otherSpaceId] = breeze.spaceIds;
    const before = (await hierarchyOf(breeze)).spaces.find((space) => space.id === otherSpaceId)?.name;

    const response = await api.patch(`${base(breeze)}/spaces/${otherSpaceId}`, 'rename-trail', { name: 'Breeze renamed' });

    expect(response.status).toBe(200);
    expect(await renameActivity(breeze.id)).toEqual([
      { operation: 'rename_space', actor_id: breeze.userActorId, trace_id: response.headers.get('X-Trace-Id'), before: { id: otherSpaceId, name: before }, after: { id: otherSpaceId, name: 'Breeze renamed' } },
    ]);
  });

  it('[api:real-rename] repeating the request returns 200 with Idempotency-Replayed and the same node, without a new activity; a name equal to the current one also records no activity', async () => {
    const list = aurora.lists[0];
    if (list === undefined) throw new Error('seed without a list');
    const first = await api.patch(`${base(aurora)}/lists/${list.id}`, 'rename-repeats', { name: 'Backlog reviewed' });
    const snapshot = await structureSnapshot(testDb.db, aurora.id);

    const replay = await api.patch(`${base(aurora)}/lists/${list.id}`, 'rename-repeats', { name: 'Backlog reviewed' });
    const same = await api.patch(`${base(aurora)}/lists/${list.id}`, 'rename-same', { name: 'Backlog reviewed' });

    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await replay.json()).toEqual(await first.json());
    expect(same.status).toBe(200);
    expect(same.headers.get('Idempotency-Replayed')).toBeNull();
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual({ ...snapshot, idempotencyKeys: snapshot.idempotencyKeys + 1 });
  });

  it('[api:real-rename] the same key with another name returns 409 idempotency, without changing the name', async () => {
    const [spaceId] = aurora.spaceIds;
    await api.patch(`${base(aurora)}/spaces/${spaceId}`, 'rename-diverges', { name: 'Name A' });

    const response = await api.patch(`${base(aurora)}/spaces/${spaceId}`, 'rename-diverges', { name: 'Name B' });

    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'idempotency' });
    expect((await hierarchyOf(aurora)).spaces.find((space) => space.id === spaceId)?.name).toBe('Name A');
  });

  it('[api:real-rename] without the key or with an invalid name returns 422 and nothing is written', async () => {
    const [spaceId] = aurora.spaceIds;
    const before = await structureSnapshot(testDb.db, aurora.id);

    const noKey = await api.patch(`${base(aurora)}/spaces/${spaceId}`, undefined, { name: 'x' });
    const blank = await api.patch(`${base(aurora)}/spaces/${spaceId}`, 'rename-blank', { name: '   ' });
    const nul = await api.patch(`${base(aurora)}/folders/${aurora.folderId}`, 'rename-null', { name: 'a\u0000b' });

    expect([noKey.status, blank.status, nul.status]).toEqual([422, 422, 422]);
    expect((await errorOf(nul)).details).toEqual({ issues: [{ path: ['name'], code: 'invalid_character' }] });
    expect(await structureSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:real-rename] a node from another workspace returns 404 and stays intact, and a workspace the person is not a member of returns 404 on the three routes', async () => {
    const before = await structureSnapshot(testDb.db, stranger.workspaceId);
    const breezeBefore = await structureSnapshot(testDb.db, breeze.id);

    const foreignSpace = await api.patch(`${base(aurora)}/spaces/${stranger.spaceId}`, 'foreign-1', { name: 'x' });
    const foreignNodes = [
      foreignSpace,
      await api.patch(`${base(aurora)}/folders/${breeze.folderId}`, 'foreign-2', { name: 'x' }),
      await api.patch(`${base(aurora)}/lists/${stranger.listId}`, 'foreign-3', { name: 'x' }),
    ];
    const foreignWorkspace = [
      await api.patch(`/workspaces/${stranger.workspaceId}/spaces/${stranger.spaceId}`, 'foreign-4', { name: 'x' }),
      await api.patch(`/workspaces/${stranger.workspaceId}/folders/${breeze.folderId}`, 'foreign-5', { name: 'x' }),
      await api.patch(`/workspaces/${stranger.workspaceId}/lists/${stranger.listId}`, 'foreign-6', { name: 'x' }),
    ];

    expect(foreignNodes.map((response) => response.status)).toEqual([404, 404, 404]);
    expect((await errorOf(foreignSpace)).details).toEqual({ resource: 'space' });
    expect(foreignWorkspace.map((response) => response.status)).toEqual([404, 404, 404]);
    expect(await structureSnapshot(testDb.db, stranger.workspaceId)).toEqual(before);
    expect(await structureSnapshot(testDb.db, breeze.id)).toEqual(breezeBefore);
  });
});

describe('[api:last-changed-by] through the API against Postgres', () => {
  let agent: Awaited<ReturnType<typeof grantAgentSession>>;

  beforeAll(async () => {
    agent = await grantAgentSession(testDb.db, { ctx: { workspaceId: aurora.id, actorId: aurora.userActorId }, agentActorId: aurora.agentActorId });
  });

  it('[api:last-changed-by] creating, editing (by an agent) and reading show the actor of the current revision on the task and on the list row', async () => {
    const list = aurora.lists[0];
    if (list === undefined) throw new Error('seed without a list');
    const created = TaskOutput.parse(await (await api.post(`${base(aurora)}/tasks`, 'meta-create', { listId: list.id, title: 'Who changed it last' })).json());
    expect(created.updatedByActorId).toBe(aurora.userActorId);

    await core.updateTask(agent.ctx, UpdateTaskInput.parse({ taskId: created.id, expectedRevision: 1, changes: { priority: 'high' } }), randomUUID());

    const read = TaskOutput.parse(await (await api.get(`${base(aurora)}/tasks/${created.ref}`)).json());
    expect(read).toMatchObject({ revision: 2, authorActorId: aurora.userActorId, updatedByActorId: aurora.agentActorId });
    const page = ListTasksOutput.parse(await (await api.get(`${base(aurora)}/lists/${list.id}/tasks`)).json());
    expect(page.items.find((item) => item.id === created.id)?.updatedByActorId).toBe(aurora.agentActorId);
    const edited = TaskOutput.parse(await (await api.patch(`${base(aurora)}/tasks/${created.id}`, 'meta-edit', { expectedRevision: 2, changes: { priority: 'normal' } })).json());
    expect(edited.updatedByActorId).toBe(aurora.userActorId);
  });

  it('[api:session-in-activity] the history through the API carries the agent session (id and name) and null for the person', async () => {
    const list = aurora.lists[0];
    if (list === undefined) throw new Error('seed without a list');
    const created = TaskOutput.parse(await (await api.post(`${base(aurora)}/tasks`, 'meta-session', { listId: list.id, title: 'History with session' })).json());
    await core.updateTask(agent.ctx, UpdateTaskInput.parse({ taskId: created.id, expectedRevision: 1, changes: { title: 'History with session 2' } }), randomUUID());

    const response = await api.get(`${base(aurora)}/tasks/${created.id}/activity`);

    expect(response.status).toBe(200);
    const entries: ActivityEntry[] = ListTaskActivityOutput.parse(await response.json()).items;
    expect(entries.map((entry) => [entry.operation, entry.session])).toEqual([
      ['create_task', null],
      ['update_task', { id: agent.sessionId, name: 'Test connection' }],
    ]);
  });
});
