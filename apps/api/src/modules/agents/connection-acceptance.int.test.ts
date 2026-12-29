import {
  CreateConnectionResponse,
  CreateTaskToolOutput,
  GetSessionToolOutput,
  ListWorkPeriodsOutput,
  UndoAgentSessionResponse,
  WorkPeriodOutput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, taskState, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type McpClient, type RunningApi } from '../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let person: ContractClient;
let aurora: SeededWorkspace;
let mcp: McpClient | undefined;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  const app = createContractApp(core, clock);
  person = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await mcp?.close();
  await api.close();
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;
const key = (label: string) => `${label}-${randomUUID()}`;
const personCtx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });

function listIn(spaceId: string): string {
  const list = aurora.lists.find((candidate) => candidate.spaceId === spaceId);
  if (list === undefined) throw new Error('the seed has a list in each space');
  return list.id;
}

describe('[api:connection-acceptance] a connection with tasks:write in two spaces', () => {
  it('[api:connection-acceptance] the agent writes in both spaces without a session, outside is not_found, a doc is forbidden by scope, and the undo of the open period archives both tasks', async () => {
    const [first, second] = aurora.spaceIds;
    const third = (await core.createSpace(personCtx(), { name: 'Outside the places' }, key('space'))).response.id;
    const outsideList = (await core.createList(personCtx(), { spaceId: third, name: 'Outside list' }, key('list'))).response.id;

    const response = await person.post(`${base()}/connections`, key('connection'), {
      name: 'Claude Code',
      scopes: ['tasks:write'],
      places: [
        { kind: 'space', id: first },
        { kind: 'space', id: second },
      ],
    });
    expect(response.status).toBe(201);
    const created = CreateConnectionResponse.parse(await response.json());
    if (created.token === undefined) throw new Error('the token text comes on the first execution');
    expect(created.token.startsWith('psp_')).toBe(true);
    expect(created.connection.expiresAt).not.toBeNull();

    mcp = await connectClient(api.mcpUrl, created.token);
    const before = structured(await mcp.call('get_session', {}), GetSessionToolOutput);
    expect(before.connection).toMatchObject({ id: created.connection.id, scopes: ['tasks:write'] });
    expect(before.connection.places.map((place) => (place.kind === 'workspace' ? place.kind : place.id))).toEqual([first, second]);
    expect(before.period).toBeNull();

    const tasks = [
      structured(await mcp.call('create_task', { listId: listIn(first), title: 'Task in the first space', idempotencyKey: key('agent') }), CreateTaskToolOutput),
      structured(await mcp.call('create_task', { listId: listIn(second), title: 'Task in the second space', idempotencyKey: key('agent') }), CreateTaskToolOutput),
    ];

    const outside = errorOf(await mcp.call('create_task', { listId: outsideList, title: 'Outside the places', idempotencyKey: key('agent') }));
    expect(outside).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    expect(outside.message).toBe('Not found, or outside your reach: the places of your connection.');
    const doc = errorOf(await mcp.call('create_doc', { title: 'No permission for docs', location: { kind: 'space', id: first }, idempotencyKey: key('agent') }));
    expect(doc).toMatchObject({ code: 'forbidden', details: { scope: 'docs:write' } });

    const periods = ListWorkPeriodsOutput.parse(await (await person.get(`${base()}/agent-sessions?connectionId=${created.connection.id}`)).json()).items;
    expect(periods).toHaveLength(1);
    const [period] = periods;
    if (period === undefined) throw new Error('one period');
    expect(period.state).toBe('open');
    expect(structured(await mcp.call('get_session', {}), GetSessionToolOutput).period?.id).toBe(period.id);
    const writes = await (await person.get(`${base()}/agent-sessions/${period.id}/writes`)).json();
    expect(writes).toMatchObject({ items: [{ operation: 'create_task' }, { operation: 'create_task' }] });

    const undone = await person.post(`${base()}/agent-sessions/${period.id}/undo`, key('undo'), undefined);

    expect(undone.status).toBe(200);
    const items = UndoAgentSessionResponse.parse(await undone.json()).items.map((item) => [item.itemId, item.effect]);
    expect(items.sort()).toEqual(tasks.map((task) => [task.id, 'archive']).sort());
    for (const task of tasks) expect((await taskState(testDb.db, aurora.id, task.id)).archivedAt).not.toBeNull();
    expect(WorkPeriodOutput.parse(await (await person.get(`${base()}/agent-sessions/${period.id}`)).json()).state).toBe('closed');
    structured(await mcp.call('create_task', { listId: listIn(first), title: 'After the undo', idempotencyKey: key('agent') }), CreateTaskToolOutput);
    const after = structured(await mcp.call('get_session', {}), GetSessionToolOutput).period;
    expect(after).not.toBeNull();
    expect(after?.id).not.toBe(period.id);
  });
});
