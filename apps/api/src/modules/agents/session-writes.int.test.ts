import { ErrorResponse, ListSessionWritesOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  type AgentGrant,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const T0 = new Date('2026-11-06T12:00:00.000Z');
const clock = movableClock(T0);

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let api: ContractClient;
let aurora: SeededWorkspace;
let stranger: CoreFixture;
let strangerSessionId: string;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
  const strangerAgent = await grantAgentSession(testDb.db, { ctx: stranger.ctx, agentActorId: stranger.agentActorId, now: T0 });
  await core.createSpace(strangerAgent.ctx, { name: 'Space foreign' }, 'foreign-1', T0);
  strangerSessionId = strangerAgent.sessionId;
});

afterAll(async () => {
  await testDb.dispose();
});

const writesUrl = (workspaceId: string, sessionId: string, query = '') => `/workspaces/${workspaceId}/agent-sessions/${sessionId}/writes${query}`;

let counter = 0;
const nextKey = () => `writes-${String((counter += 1))}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function writesOf(sessionId: string, query = '') {
  const response = await api.get(writesUrl(aurora.id, sessionId, query));
  expect(response.status).toBe(200);
  return ListSessionWritesOutput.parse(await response.json());
}

async function finish(sessionId: string): Promise<void> {
  await endSession(core, { workspaceId: aurora.id, actorId: aurora.userActorId }, sessionId, T0);
}

async function grant(): Promise<AgentGrant> {
  return grantAgentSession(testDb.db, { ctx: { workspaceId: aurora.id, actorId: aurora.userActorId }, agentActorId: aurora.agentActorId, now: T0 });
}

async function importation(g: AgentGrant) {
  const space = (await core.createSpace(g.ctx, { name: 'Construction site of the farm' }, nextKey(), T0)).response;
  const folder = (await core.createFolder(g.ctx, { spaceId: space.id, name: 'Electrical' }, nextKey(), T0)).response;
  const list = (await core.createList(g.ctx, { spaceId: space.id, folderId: folder.id, name: 'Shopping' }, nextKey(), T0)).response;
  const created = (await core.createTask(g.ctx, { listId: list.id, title: 'Buy wires' }, nextKey(), T0)).response;
  const person = await api.post(`/workspaces/${aurora.id}/tasks`, nextKey(), { listId: list.id, title: 'Task of the person' });
  expect(person.status).toBe(201);
  await core.updateTask(g.ctx, { taskId: created.id, expectedRevision: 1, changes: { title: 'Buy 2.5 mm wires', priority: 'high' } }, nextKey(), T0);
  return { space, folder, list, created };
}

describe('[api:session-writes-real] GET /agent-sessions/{sessionId}/writes against a real Postgres', () => {
  it('[api:session-writes-real] returns what the agent did, from the most recent write to the oldest, with the target, the place and the changes, in the response schema', async () => {
    const g = await grant();
    const world = await importation(g);

    const { items, nextCursor, totals } = await writesOf(g.sessionId);

    expect(nextCursor).toBeNull();
    expect(totals).toEqual([
      { operation: 'create_folder', count: 1 },
      { operation: 'create_list', count: 1 },
      { operation: 'create_space', count: 1 },
      { operation: 'create_task', count: 1 },
      { operation: 'update_task', count: 1 },
    ]);
    expect(items.map((item) => [item.operation, item.target.kind, item.target.name])).toEqual([
      ['update_task', 'task', 'Buy 2.5 mm wires'],
      ['create_task', 'task', 'Buy 2.5 mm wires'],
      ['create_list', 'list', 'Shopping'],
      ['create_folder', 'folder', 'Electrical'],
      ['create_space', 'space', 'Construction site of the farm'],
    ]);
    expect(items[0]?.target).toEqual({
      kind: 'task',
      id: world.created.id,
      ref: world.created.ref,
      name: 'Buy 2.5 mm wires',
      spaceId: world.space.id,
      folderId: world.folder.id,
      listId: world.list.id,
    });
    expect(items[0]?.changes).toEqual([
      { field: 'title', from: 'Buy wires', to: 'Buy 2.5 mm wires' },
      { field: 'priority', from: null, to: 'high' },
    ]);
    expect(items[2]?.target).toMatchObject({ kind: 'list', id: world.list.id, ref: null, spaceId: world.space.id, folderId: world.folder.id, listId: null });
    expect(items[4]?.target).toMatchObject({ kind: 'space', spaceId: null, folderId: null, listId: null });
    expect(items.slice(1).every((item) => item.changes.length === 0)).toBe(true);
    expect(items.every((item) => Number.isFinite(Date.parse(item.createdAt)))).toBe(true);
    await finish(g.sessionId);
  });

  it('[api:session-writes-real] the pages follow the nextCursor without repeating or losing a write, and the person and the other sessions stay out', async () => {
    const first = await grant();
    await importation(first);
    await finish(first.sessionId);
    const second = await grant();
    await core.createSpace(second.ctx, { name: 'Space of the second session' }, nextKey(), T0);
    const all = await writesOf(first.sessionId);

    const page1 = await writesOf(first.sessionId, '?limit=2');
    const page2 = await writesOf(first.sessionId, `?limit=2&cursor=${page1.nextCursor ?? ''}`);
    const page3 = await writesOf(first.sessionId, `?limit=2&cursor=${page2.nextCursor ?? ''}`);

    expect(all.items).toHaveLength(5);
    expect([page1.items.length, page2.items.length, page3.items.length]).toEqual([2, 2, 1]);
    expect([page1.nextCursor === null, page2.nextCursor === null, page3.nextCursor === null]).toEqual([false, false, true]);
    expect([...page1.items, ...page2.items, ...page3.items]).toEqual(all.items);
    expect([page1.totals, page2.totals, page3.totals]).toEqual([all.totals, all.totals, all.totals]);
    expect(all.totals.reduce((sum, total) => sum + total.count, 0)).toBe(5);
    expect(all.items.some((item) => item.target.name === 'Task of the person')).toBe(false);
    expect((await writesOf(second.sessionId)).items.map((item) => item.target.name)).toEqual(['Space of the second session']);
    await finish(second.sessionId);
  });

  it('[api:session-writes-real] the active session without writes returns the empty list, with 200', async () => {
    const g = await grant();

    expect(await writesOf(g.sessionId)).toEqual({ items: [], nextCursor: null, totals: [] });
    await finish(g.sessionId);
  });

  it('[api:session-writes-real] session from another workspace or nonexistent is 404 of agent_session; workspace the person is not a member of is 404 of workspace', async () => {
    const g = await grant();

    const foreign = await api.get(writesUrl(aurora.id, strangerSessionId));
    const missing = await api.get(writesUrl(aurora.id, '019a0000-0000-7000-8000-0000000000ff'));
    const noAccess = await api.get(writesUrl(stranger.workspaceId, g.sessionId));

    expect(foreign.status).toBe(404);
    expect((await errorOf(foreign)).details).toEqual({ resource: 'agent_session' });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'agent_session' });
    expect(noAccess.status).toBe(404);
    expect((await errorOf(noAccess)).details).toEqual({ resource: 'workspace' });
    await finish(g.sessionId);
  });

  it('[api:session-writes-real] limit outside 1 to 100, invented cursor and cursor from another session are 422; without the person’s session, 401, and the agent’s token does not open the route', async () => {
    const first = await grant();
    await core.createSpace(first.ctx, { name: 'One' }, nextKey(), T0);
    await core.createSpace(first.ctx, { name: 'Two' }, nextKey(), T0);
    const cursor = (await writesOf(first.sessionId, '?limit=1')).nextCursor ?? '';
    await finish(first.sessionId);
    const second = await grant();

    const limits = [await api.get(writesUrl(aurora.id, second.sessionId, '?limit=0')), await api.get(writesUrl(aurora.id, second.sessionId, '?limit=101'))];
    const invented = await api.get(writesUrl(aurora.id, second.sessionId, '?cursor=made-up'));
    const crossed = await api.get(writesUrl(aurora.id, second.sessionId, `?cursor=${cursor}`));
    const anonymous = await app.request(writesUrl(aurora.id, second.sessionId));
    const withAgentToken = await app.request(writesUrl(aurora.id, second.sessionId), { headers: { Authorization: `Bearer ${second.token}` } });

    expect(limits.map((response) => response.status)).toEqual([422, 422]);
    expect((await errorOf(invented)).details?.issues).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    expect((await errorOf(crossed)).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(anonymous.status).toBe(401);
    expect(withAgentToken.status).toBe(401);
    await finish(second.sessionId);
  });
});
