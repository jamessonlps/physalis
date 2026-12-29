import {
  CreateConnectionResponse,
  GetSessionToolOutput,
  HierarchyOutput,
  ListDocsToolOutput,
  ListWorkPeriodsOutput,
  MoveDocToolOutput,
  MoveFolderToolOutput,
  MoveListToolOutput,
  ReorderSpaceToolOutput,
  type ConnectionScope,
  type ConnectionSummary,
  UndoAgentSessionPreview,
  UndoAgentSessionResponse,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type McpClient, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let person: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  const app = createContractApp(core, clock);
  person = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;
const key = (label: string) => `${label}-${randomUUID()}`;
const ctx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });

async function agentWith(scopes: ConnectionScope[]): Promise<{ mcp: McpClient; connection: ConnectionSummary }> {
  const body = { name: `Claude Code ${randomUUID().slice(0, 6)}`, scopes, places: [{ kind: 'workspace' }] };
  const created = CreateConnectionResponse.parse(await (await person.post(`${base()}/connections`, key('connection'), body)).json());
  if (created.token === undefined) throw new Error('the token text comes on the first execution');
  return { mcp: await connectClient(api.mcpUrl, created.token), connection: created.connection };
}

async function periodOf(connectionId: string): Promise<string> {
  const periods = ListWorkPeriodsOutput.parse(await (await person.get(`${base()}/agent-sessions?connectionId=${connectionId}`)).json());
  return periods.items[0]?.id ?? '';
}

async function hierarchy() {
  return HierarchyOutput.parse(await (await person.get(`${base()}/hierarchy`)).json());
}

const Row = z.object({ operation: z.string(), actor_id: z.uuid(), session_id: z.uuid().nullable() });

describe('[api:mcp-agent-structure] the four moves over MCP HTTP', () => {
  it('[api:mcp-agent-structure] moves a folder, a list and a doc and reorders a space, with the agent activity in one work period, the refusals and list_docs in the manual order', async () => {
    const [first, second] = aurora.spaceIds;
    const folder = (await core.createFolder(ctx(), { spaceId: first, name: 'Movable Folder' }, key('p'))).response.id;
    const list = (await core.createList(ctx(), { spaceId: first, name: 'Movable List' }, key('l'))).response.id;
    const docs = [];
    for (const title of ['First', 'Second', 'Third']) docs.push((await core.createDoc(ctx(), { title, location: { kind: 'list', id: list } }, key('d'))).response);
    const { mcp, connection } = await agentWith(['structure:write']);
    try {
      expect(structured(await mcp.call('move_folder', { id: folder, spaceId: second, parentFolderId: null, idempotencyKey: 'f-1' }), MoveFolderToolOutput)).toMatchObject({ id: folder, spaceId: second, changed: true });
      expect(structured(await mcp.call('move_list', { id: list, spaceId: second, folderId: folder, idempotencyKey: 'l-1' }), MoveListToolOutput)).toMatchObject({ folderId: folder, changed: true });
      const third = docs[2];
      const firstDoc = docs[0];
      if (third === undefined || firstDoc === undefined) throw new Error('three docs');
      const manual = structured(await mcp.call('list_docs', { location: { kind: 'list', id: list }, order: 'manual' }), ListDocsToolOutput);
      expect(manual.items.map((item) => item.ref)).toEqual(docs.map((doc) => doc.ref));
      expect(structured(await mcp.call('move_doc', { doc: third.ref, location: { kind: 'list', id: list }, afterDocId: firstDoc.id, idempotencyKey: 'd-1' }), MoveDocToolOutput).changed).toBe(true);
      expect(structured(await mcp.call('list_docs', { location: { kind: 'list', id: list }, order: 'manual' }), ListDocsToolOutput).items.map((item) => item.ref)).toEqual([third.ref, firstDoc.ref, docs[1]?.ref]);
      expect(errorOf(await mcp.call('list_docs', { order: 'manual' }))).toMatchObject({ code: 'validation', details: { issues: [{ path: ['order'], code: 'order_requires_location' }] } });
      expect(structured(await mcp.call('reorder_space', { id: second, afterSpaceId: first, idempotencyKey: 's-1' }), ReorderSpaceToolOutput).changed).toBe(true);

      const foreignNeighbor = await mcp.call('move_list', { id: list, spaceId: second, folderId: null, afterListId: randomUUID(), idempotencyKey: 'n-1' });
      const otherContainer = await mcp.call('move_list', { id: list, spaceId: second, folderId: null, afterListId: aurora.lists[0]?.id, idempotencyKey: 'n-2' });
      expect(errorOf(foreignNeighbor)).toMatchObject({ code: 'conflict', details: { reason: 'order' } });
      expect(errorOf(otherContainer)).toMatchObject({ code: 'conflict', details: { reason: 'order' } });

      const period = await periodOf(connection.id);
      expect(structured(await mcp.call('get_session', {}), GetSessionToolOutput).period?.id).toBe(period);
      const { rows } = await testDb.pool.query(
        `SELECT operation, actor_id, session_id FROM activity WHERE workspace_id = $1 AND operation IN ('move_folder', 'move_list', 'move_doc', 'reorder_space') ORDER BY created_at, id`,
        [aurora.id],
      );
      expect(z.array(Row).parse(rows)).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space'].map((operation) => ({ operation, actor_id: connection.agent.id, session_id: period })));
    } finally {
      await mcp.close();
    }
  });

  it('[api:mcp-agent-structure] without the structure:write scope it is forbidden with the scope, and a list that does not exist is not_found', async () => {
    const [first, second] = aurora.spaceIds;
    const list = (await core.createList(ctx(), { spaceId: first, name: 'No permission' }, key('l'))).response.id;
    const tasksOnly = await agentWith(['tasks:write']);
    try {
      expect(errorOf(await tasksOnly.mcp.call('move_list', { id: list, spaceId: second, folderId: null, idempotencyKey: 'q-1' }))).toMatchObject({ code: 'forbidden', details: { scope: 'structure:write' } });
    } finally {
      await tasksOnly.mcp.close();
    }
    const allowed = await agentWith(['structure:write']);
    try {
      structured(await allowed.mcp.call('move_list', { id: list, spaceId: second, folderId: null, idempotencyKey: 'q-2' }), MoveListToolOutput);
      expect(errorOf(await allowed.mcp.call('move_list', { id: randomUUID(), spaceId: first, folderId: null, idempotencyKey: 'q-4' }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    } finally {
      await allowed.mcp.close();
    }
  });
});

describe('[api:agent-structure-acceptance] the acceptance criterion of part 3', () => {
  it('[api:agent-structure-acceptance] the agent moves a folder with a subfolder and a list to another cloud space and a doc to another list; "Local only" is forbidden with nothing written; the person previews from and to, undoes the period still open, and everything is back', async () => {
    const [first, second] = aurora.spaceIds;
    const folder = (await core.createFolder(ctx(), { spaceId: first, name: 'Renovation' }, key('p'))).response.id;
    const sub = (await core.createFolder(ctx(), { spaceId: first, parentFolderId: folder, name: 'Kitchen' }, key('p'))).response.id;
    const inner = (await core.createList(ctx(), { spaceId: first, folderId: sub, name: 'Budgets' }, key('l'))).response.id;
    const target = (await core.createList(ctx(), { spaceId: second, name: 'File of minutes' }, key('l'))).response.id;
    const doc = (await core.createDoc(ctx(), { title: 'Construction minutes', location: { kind: 'list', id: inner } }, key('d'))).response;
    const local = (await core.createSpace(ctx(), { name: 'Journal' }, key('s'))).response.id;
    await core.setSpaceAiPolicy(ctx(), local, { aiPolicy: 'local_only' }, key('pol'));
    const before = await hierarchy();

    const { mcp, connection } = await agentWith(['structure:write']);
    try {
      structured(await mcp.call('move_folder', { id: folder, spaceId: second, parentFolderId: null, idempotencyKey: 'a-1' }), MoveFolderToolOutput);
      structured(await mcp.call('move_doc', { doc: doc.ref, location: { kind: 'list', id: target }, idempotencyKey: 'a-2' }), MoveDocToolOutput);
      const moved = await hierarchy();
      const movedSpace = moved.spaces.find((space) => space.id === second);
      expect(movedSpace?.folders.map((node) => node.id)).toContain(folder);
      const snapshot = await (await person.get(`${base()}/hierarchy`)).text();
      expect(errorOf(await mcp.call('move_folder', { id: folder, spaceId: local, parentFolderId: null, idempotencyKey: 'a-3' })).code).toBe('forbidden');
      expect(errorOf(await mcp.call('move_list', { id: target, spaceId: local, folderId: null, idempotencyKey: 'a-4' })).code).toBe('forbidden');
      expect(await (await person.get(`${base()}/hierarchy`)).text()).toBe(snapshot);
    } finally {
      await mcp.close();
    }

    const period = await periodOf(connection.id);
    const preview = UndoAgentSessionPreview.parse(await (await person.get(`${base()}/agent-sessions/${period}/undo`)).json());
    const nameOf = (id: string) => before.spaces.find((space) => space.id === id)?.name ?? '';
    expect(preview.moves.map((move) => [move.kind, move.id, move.effect, move.detail])).toEqual([
      ['doc', doc.id, 'restore', { kind: 'move', from: [nameOf(second), 'Renovation', 'Kitchen', 'Budgets'], to: [nameOf(second), 'File of minutes'] }],
      ['folder', folder, 'restore', { kind: 'move', from: [nameOf(first)], to: [nameOf(second)] }],
    ]);
    const undone = await person.post(`${base()}/agent-sessions/${period}/undo`, key('undo'), undefined);
    expect(undone.status).toBe(200);
    expect(UndoAgentSessionResponse.parse(await undone.json()).moves.map((move) => move.effect)).toEqual(['restore', 'restore']);
    expect(await hierarchy()).toEqual(before);
    expect(before.spaces.find((space) => space.id === first)?.folders.find((node) => node.id === folder)?.folders.map((node) => node.id)).toEqual([sub]);
  });
});
