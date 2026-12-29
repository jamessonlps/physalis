import { DocLocation, type AgentRootInput } from '@physalis/contracts';
import { activity, idempotencyKeys } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  createTaskViaCore,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  type AgentGrant,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA } from '../../../queue/index.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let boss: PgBoss;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the moves from the agent');
});

const key = () => randomUUID();
const TRACE = '6cf92f3577b34da6a3ce929d0e0e4737';
const MOVES = ['move_folder', 'move_list', 'move_doc', 'reorder_space'] as const;

const open = (input: Partial<AgentGrantInput> = {}) => grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
const ctxOf = (grant: AgentGrant) => ({ ...grant.ctx, traceId: TRACE });
const movesUsed = async (grant: AgentGrant) => (await sessionUsage(testDb.db, grant.sessionId)).used.move_structure;

async function world() {
  const a = (await core.createSpace(fx.ctx, { name: 'Home' }, key())).response.id;
  const b = (await core.createSpace(fx.ctx, { name: 'Work' }, key())).response.id;
  const f = (await core.createFolder(fx.ctx, { spaceId: a, name: 'Construction' }, key())).response.id;
  const g = (await core.createFolder(fx.ctx, { spaceId: a, parentFolderId: f, name: 'Bathroom' }, key())).response.id;
  const lg = (await core.createList(fx.ctx, { spaceId: a, folderId: g, name: 'Shopping for the bathroom' }, key())).response.id;
  const l = (await core.createList(fx.ctx, { spaceId: a, name: 'Shopping' }, key())).response.id;
  const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: lg });
  const d = (await core.createDoc(fx.ctx, { title: 'Minutes', location: DocLocation.parse({ kind: 'list', id: l }) }, key())).response;
  return { a, b, f, g, lg, l, task, d };
}

async function localSpace(name: string): Promise<string> {
  const id = (await core.createSpace(fx.ctx, { name }, key())).response.id;
  await core.setSpaceAiPolicy(fx.ctx, id, { aiPolicy: 'local_only' }, key());
  return id;
}

const PlaceRow = z.object({ space_id: z.uuid().nullable(), parent: z.uuid().nullable() });
async function placeOf(kind: 'folders' | 'lists', id: string) {
  const column = kind === 'folders' ? 'parent_folder_id' : 'folder_id';
  const { rows } = await testDb.pool.query(`SELECT space_id, ${column} AS parent FROM ${kind} WHERE id = $1`, [id]);
  return PlaceRow.parse(rows[0]);
}
const IdRow = z.object({ id: z.uuid() });
async function spaceOrder(): Promise<string[]> {
  const { rows } = await testDb.pool.query(`SELECT id FROM spaces WHERE workspace_id = $1 AND archived_at IS NULL ORDER BY position COLLATE "C", id`, [fx.workspaceId]);
  return z.array(IdRow).parse(rows).map((row) => row.id);
}
const DocPlace = z.object({ space_id: z.uuid().nullable(), folder_id: z.uuid().nullable(), list_id: z.uuid().nullable() });
async function docPlace(id: string) {
  const { rows } = await testDb.pool.query('SELECT space_id, folder_id, list_id FROM docs WHERE item_id = $1', [id]);
  return DocPlace.parse(rows[0]);
}

const moveActivities = () =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, traceId: activity.traceId, itemId: activity.itemId, revision: activity.revision, before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.operation, [...MOVES])))
    .orderBy(asc(activity.createdAt), asc(activity.id));

async function queued(): Promise<string[]> {
  const { rows } = await testDb.pool.query(`SELECT singleton_key AS id FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created' AND data->>'workspaceId' = $1`, [fx.workspaceId]);
  return z.array(IdRow).parse(rows).map((row) => row.id).sort();
}
const clearJobs = () => testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);

const TableRow = z.object({ name: z.string() });
const HashRow = z.object({ hash: z.string() });
async function fingerprint(): Promise<Record<string, string>> {
  const tables = z
    .array(TableRow)
    .parse(
      (await testDb.pool.query("select format('%I.%I', table_schema, table_name) as name from information_schema.tables where table_type = 'BASE TABLE' and table_schema = 'public' order by 1"))
        .rows,
    );
  const [jobs] = z
    .array(HashRow)
    .parse((await testDb.pool.query("select md5(coalesce(string_agg(id::text, '|' order by id), '')) as hash from pgboss.job where data->>'workspaceId' = $1", [fx.workspaceId])).rows);
  const result: Record<string, string> = { 'pgboss.job': jobs?.hash ?? '' };
  for (const table of tables) {
    const [row] = z.array(HashRow).parse((await testDb.pool.query(`select md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text), '')) as hash from ${table.name} t`)).rows);
    result[table.name] = row?.hash ?? '';
  }
  return result;
}

async function refused(write: () => Promise<unknown>) {
  const before = await fingerprint();
  const error = await domainErrorOf(write());
  expect(await fingerprint()).toEqual(before);
  return error;
}

describe('[core:agent-moves] the four structure moves by the agent', () => {
  it('[core:agent-moves] moves a folder with its subtree to another space, a list into a folder, a doc to another space and reorders a space, with the activity of the agent and the writes counted', async () => {
    const w = await world();
    const grant = await open();
    const ctx = ctxOf(grant);

    const folder = await core.agentMoveFolder(ctx, w.f, { spaceId: w.b, parentFolderId: null }, key());
    expect(folder.response).toEqual({ id: w.f, spaceId: w.b, parentFolderId: null, changed: true });
    expect(await placeOf('folders', w.g)).toEqual({ space_id: w.b, parent: w.f });
    expect(await placeOf('lists', w.lg)).toEqual({ space_id: w.b, parent: w.g });

    const list = await core.agentMoveList(ctx, w.l, { spaceId: w.b, folderId: w.g, beforeListId: null, afterListId: w.lg }, key());
    expect(list.response).toEqual({ id: w.l, spaceId: w.b, folderId: w.g, changed: true });

    const doc = await core.agentMoveDoc(ctx, w.d.ref, { location: { kind: 'space', id: w.a } }, key());
    expect(doc.response).toEqual({ id: w.d.id, ref: w.d.ref, location: { kind: 'space', id: w.a }, changed: true });
    expect(await docPlace(w.d.id)).toEqual({ space_id: w.a, folder_id: null, list_id: null });

    const space = await core.agentReorderSpace(ctx, w.b, { afterSpaceId: fx.spaceId }, key());
    expect(space.response).toEqual({ id: w.b, changed: true });
    expect((await spaceOrder()).indexOf(w.b)).toBeLessThan((await spaceOrder()).indexOf(fx.spaceId));

    const entries = await moveActivities();
    expect(entries.map((entry) => [entry.operation, entry.actorId, entry.sessionId, entry.traceId, entry.itemId, entry.revision])).toEqual([
      ['move_folder', fx.agentActorId, grant.sessionId, TRACE, null, null],
      ['move_list', fx.agentActorId, grant.sessionId, TRACE, null, null],
      ['move_doc', fx.agentActorId, grant.sessionId, TRACE, w.d.id, null],
      ['reorder_space', fx.agentActorId, grant.sessionId, TRACE, null, null],
    ]);
    expect(entries[0]?.before).toMatchObject({ id: w.f, spaceId: w.a, parentFolderId: null });
    expect(entries[0]?.after).toMatchObject({ id: w.f, spaceId: w.b, parentFolderId: null });
    expect(entries[2]?.after).toMatchObject({ id: w.d.id, ref: w.d.ref, location: { kind: 'space', id: w.a } });
    for (const entry of entries) expect(entry.after).not.toHaveProperty('archivedAt');
    expect(await movesUsed(grant)).toBe(4);
  });

  it('[core:agent-moves] the agent activity has the same before and after as the person\'s for the same move', async () => {
    const w = await world();
    const grant = await open();
    await core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.b, folderId: null }, key());
    await core.moveList(fx.ctx, w.l, { spaceId: w.a, folderId: null, beforeListId: null, afterListId: null }, key());
    const [agent, person] = await moveActivities();
    expect(Object.keys(agent?.before ?? {}).sort()).toEqual(Object.keys(person?.before ?? {}).sort());
    expect(Object.keys(agent?.after ?? {}).sort()).toEqual(Object.keys(person?.after ?? {}).sort());
    expect(person).toMatchObject({ actorId: fx.actorId, sessionId: null });
    expect(agent?.after).toEqual(person?.before);
  });

  it('[core:agent-moves] already there: the same place and the same order answer changed false, with no activity', async () => {
    const w = await world();
    const grant = await open();
    const same = await core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.a, folderId: null }, key());
    expect(same.response).toEqual({ id: w.l, spaceId: w.a, folderId: null, changed: false });
    expect((await core.agentMoveDoc(ctxOf(grant), w.d.id, { location: { kind: 'list', id: w.l } }, key())).response.changed).toBe(false);
    expect((await core.agentMoveFolder(ctxOf(grant), w.g, { spaceId: w.a, parentFolderId: w.f }, key())).response.changed).toBe(false);
    expect((await core.agentReorderSpace(ctxOf(grant), w.b, {}, key())).response).toEqual({ id: w.b, changed: false });
    expect(await moveActivities()).toEqual([]);
  });

  it('[core:agent-moves] reindexes like the person: the tasks below always, the docs only across spaces', async () => {
    const w = await world();
    const grant = await open();
    await clearJobs();
    await core.agentMoveList(ctxOf(grant), w.lg, { spaceId: w.a, folderId: w.f }, key());
    expect(await queued()).toEqual([w.task.id]);
    await clearJobs();
    await core.agentMoveDoc(ctxOf(grant), w.d.id, { location: { kind: 'space', id: w.b } }, key());
    expect(await queued()).toEqual([w.d.id]);
    await clearJobs();
    await core.agentMoveFolder(ctxOf(grant), w.f, { spaceId: w.b, parentFolderId: null }, key());
    expect(await queued()).toEqual([w.task.id]);
  });

  it('[core:agent-moves] the same spans as the person, with the session id of the session and no name of space, folder, list or doc', async () => {
    const w = await world();
    const grant = await open();
    exporter.reset();
    await core.agentReorderSpace(ctxOf(grant), w.b, { afterSpaceId: w.a }, key());
    await core.agentMoveFolder(ctxOf(grant), w.g, { spaceId: w.a, parentFolderId: null }, key());
    await core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveDoc(ctxOf(grant), w.d.id, { location: { kind: 'space', id: w.a } }, key());
    const spans = exporter.getFinishedSpans().filter((span) => ['space.reorder', 'folder.move', 'list.move', 'doc.move'].includes(span.name));
    expect(spans.map((span) => span.name)).toEqual(['space.reorder', 'folder.move', 'list.move', 'doc.move']);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({ workspace_id: fx.workspaceId, session_id: grant.sessionId });
      for (const name of ['Home', 'Work', 'Construction', 'Bathroom', 'Shopping', 'Minutes']) expect(JSON.stringify(span.attributes)).not.toContain(name);
    }
  });
});

describe('[core:agent-move-scope] the reach of the node and of the destination', () => {
  it('[core:agent-move-scope] the node outside the places is the not_found of its resource; nothing changes', async () => {
    const w = await world();
    const grant = await open({ root: { kind: 'space', id: w.b } });
    const ctx = ctxOf(grant);
    expect(await refused(() => core.agentMoveFolder(ctx, w.f, { spaceId: w.b, parentFolderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await refused(() => core.agentMoveList(ctx, w.l, { spaceId: w.b, folderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await refused(() => core.agentMoveDoc(ctx, w.d.ref, { location: { kind: 'space', id: w.b } }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
  });

  it('[core:agent-move-scope] the destination outside the places is the not_found of its container; in "Local only", forbidden; a node in "Local only" is forbidden too', async () => {
    const w = await world();
    const local = await localSpace('Local only');
    const inA = await open({ root: { kind: 'space', id: w.a } });
    expect(await refused(() => core.agentMoveList(ctxOf(inA), w.l, { spaceId: w.b, folderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent folder' });
    const inF = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id, root: { kind: 'folder', id: w.f } });
    expect(await refused(() => core.agentMoveList(ctxOf(inF), w.l, { spaceId: w.a, folderId: w.f }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await refused(() => core.agentMoveList(ctxOf(inF), w.lg, { spaceId: w.a, folderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    const wide = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Broad Agent' })).id });
    expect(await refused(() => core.agentMoveList(ctxOf(wide), w.l, { spaceId: local, folderId: null }, key()))).toEqual({ kind: 'forbidden' });
    expect(await refused(() => core.agentMoveDoc(ctxOf(wide), w.d.id, { location: { kind: 'space', id: local } }, key()))).toEqual({ kind: 'forbidden' });
    expect(await refused(() => core.agentMoveFolder(ctxOf(wide), w.f, { spaceId: local, parentFolderId: null }, key()))).toEqual({ kind: 'forbidden' });
    const hidden = (await core.createList(fx.ctx, { spaceId: local, name: 'Hidden one' }, key())).response.id;
    expect(await refused(() => core.agentMoveList(ctxOf(wide), hidden, { spaceId: w.a, folderId: null }, key()))).toEqual({ kind: 'forbidden' });
  });

  it('[core:agent-move-scope] out of the places is not_found before folder_cycle, folder_too_deep and folder_outside_space', async () => {
    const w = await world();
    const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent of B' });
    const inB = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id, root: { kind: 'space', id: w.b } });
    expect(await refused(() => core.agentMoveFolder(ctxOf(inB), w.f, { spaceId: w.a, parentFolderId: w.g }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await refused(() => core.agentMoveFolder(ctxOf(inB), w.f, { spaceId: w.b, parentFolderId: w.g }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
    const wide = await open();
    expect(await refused(() => core.agentMoveFolder(ctxOf(wide), w.f, { spaceId: w.a, parentFolderId: w.g }, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'folder_cycle' }] });
    expect(await refused(() => core.agentMoveFolder(ctxOf(wide), w.f, { spaceId: w.b, parentFolderId: w.g }, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'folder_outside_space' }] });
    let parent = w.g;
    for (const name of ['N3', 'N4']) parent = (await core.createFolder(fx.ctx, { spaceId: w.a, parentFolderId: parent, name }, key())).response.id;
    const deep = (await core.createFolder(fx.ctx, { spaceId: w.b, name: 'Shallow' }, key())).response.id;
    await core.createFolder(fx.ctx, { spaceId: w.b, parentFolderId: deep, name: 'Child' }, key());
    expect(await refused(() => core.agentMoveFolder(ctxOf(wide), deep, { spaceId: w.a, parentFolderId: parent }, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'folder_too_deep' }] });
    expect(await refused(() => core.agentMoveFolder(ctxOf(inB), deep, { spaceId: w.a, parentFolderId: parent }, key()))).toMatchObject({ kind: 'not_found' });
  });

  it('[core:agent-move-scope] moving the place itself out of it is the not_found of the destination', async () => {
    const w = await world();
    const rooted = await open({ root: { kind: 'folder', id: w.f } });
    expect(await refused(() => core.agentMoveFolder(ctxOf(rooted), w.f, { spaceId: w.b, parentFolderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent of the list' });
    const listRoot = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id, root: { kind: 'list', id: w.l } });
    expect(await refused(() => core.agentMoveList(ctxOf(listRoot), w.l, { spaceId: w.a, folderId: w.f }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
  });

  it('[core:agent-move-scope] reorder_space needs a token with no root and the whole workspace in the session; a "Local only" neighbor is conflict order', async () => {
    const w = await world();
    const folderToken = await open({ root: { kind: 'folder', id: w.f } });
    expect(await refused(() => core.agentReorderSpace(ctxOf(folderToken), w.a, {}, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent space' });
    const spaceToken = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id, root: { kind: 'space', id: w.a } });
    expect(await refused(() => core.agentReorderSpace(ctxOf(spaceToken), w.a, {}, key()))).toEqual({ kind: 'forbidden' });
    const creator = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent creator' })).id });
    const created = (await core.createSpace(creator.ctx, { name: 'Created' }, key())).response.id;
    const narrow = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Narrow Agent' })).id, root: { kind: 'space', id: created } });
    expect(await refused(() => core.agentReorderSpace(ctxOf(narrow), created, {}, key()))).toEqual({ kind: 'forbidden' });
    await endSession(core, fx.ctx, folderToken.sessionId);
    const wide = await open();
    const local = await localSpace('Local only');
    expect(await refused(() => core.agentReorderSpace(ctxOf(wide), w.b, { afterSpaceId: local }, key()))).toEqual({ kind: 'conflict', reason: 'order' });
    expect(await refused(() => core.agentReorderSpace(ctxOf(wide), w.b, { afterSpaceId: randomUUID() }, key()))).toEqual({ kind: 'conflict', reason: 'order' });
  });

  it('[core:agent-move-scope] a destination that does not exist is not_found, and one that exists outside the places too', async () => {
    const w = await world();
    const grant = await open({ root: { kind: 'space', id: w.a } });
    expect(await refused(() => core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.a, folderId: randomUUID() }, key()))).toMatchObject({ kind: 'not_found' });
    expect(await refused(() => core.agentMoveDoc(ctxOf(grant), w.d.id, { location: { kind: 'list', id: randomUUID() } }, key()))).toMatchObject({ kind: 'not_found' });
    expect(await refused(() => core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.b, folderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
  });

  it('[core:agent-move-scope] inside a folder place, the agent creates and moves what it created (D21)', async () => {
    const w = await world();
    const grant = await open({ root: { kind: 'folder', id: w.f } });
    const made = (await core.createFolder(grant.ctx, { spaceId: w.a, parentFolderId: w.f, name: 'New' }, key())).response.id;
    const list = (await core.createList(grant.ctx, { spaceId: w.a, folderId: w.f, name: 'New list' }, key())).response.id;
    expect((await core.agentMoveList(ctxOf(grant), list, { spaceId: w.a, folderId: made }, key())).response.changed).toBe(true);
    expect((await core.agentMoveList(ctxOf(grant), w.lg, { spaceId: w.a, folderId: made }, key())).response.changed).toBe(true);
    expect((await core.agentMoveFolder(ctxOf(grant), made, { spaceId: w.a, parentFolderId: w.g }, key())).response.changed).toBe(true);
  });
});

describe('[core:agent-move-scope] the scope of the moves', () => {
  it('[core:agent-move-scope] the four moves need structure:write; without it, forbidden naming the scope, even with no change, and nothing is written', async () => {
    const w = await world();
    const noMove = await open({ scopes: ['tasks:write', 'docs:write'] });
    expect(await refused(() => core.agentMoveList(ctxOf(noMove), w.l, { spaceId: w.a, folderId: null }, key()))).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    expect(await refused(() => core.agentMoveFolder(ctxOf(noMove), w.f, { spaceId: w.b, parentFolderId: null }, key()))).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    expect(await refused(() => core.agentMoveDoc(ctxOf(noMove), w.d.id, { location: { kind: 'space', id: w.b } }, key()))).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    expect(await refused(() => core.agentReorderSpace(ctxOf(noMove), w.b, {}, key()))).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    const moving = await open({ scopes: ['structure:write'] });
    expect((await core.agentMoveList(ctxOf(moving), w.l, { spaceId: w.b, folderId: null }, key())).response.changed).toBe(true);
  });
});

describe('[core:agent-move-idempotency] the key of an agent move', () => {
  it('[core:agent-move-idempotency] a repetition returns the stored response with no new write; another destination or other neighbors with the same key is conflict idempotency; an absent neighbor and a null one are the same request', async () => {
    const w = await world();
    const grant = await open();
    const k = key();
    const first = await core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.b, folderId: null }, k);
    const again = await core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.b, folderId: null, beforeListId: null, afterListId: null }, k);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await movesUsed(grant)).toBe(1);
    expect(await refused(() => core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.a, folderId: null }, k))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await refused(() => core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.b, folderId: null, afterListId: w.lg }, k))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:agent-move-idempotency] the node taken out of the places by the person is not_found on the repetition; the same key of the person and of the agent does not collide', async () => {
    const w = await world();
    const grant = await open({ root: { kind: 'space', id: w.a } });
    const k = key();
    await core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.a, folderId: w.f }, k);
    await core.moveList(fx.ctx, w.l, { spaceId: w.b, folderId: null, beforeListId: null, afterListId: null }, k);
    expect(await domainErrorOf(core.agentMoveList(ctxOf(grant), w.l, { spaceId: w.a, folderId: w.f }, k))).toEqual({ kind: 'not_found', resource: 'list' });
    const keys = await testDb.db.select({ actorId: idempotencyKeys.actorId }).from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.key, k)));
    expect(keys.map((row) => row.actorId).sort()).toEqual([fx.agentActorId, fx.actorId].sort());
  });
});

describe('[core:agent-move-scope] the places against a moved node (helper)', () => {
  it('[core:agent-move-scope] a root of kind list never reaches a folder move', async () => {
    const w = await world();
    const root: AgentRootInput = { kind: 'list', id: w.lg };
    const grant = await open({ root });
    expect(await refused(() => core.agentMoveFolder(ctxOf(grant), w.g, { spaceId: w.b, parentFolderId: null }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
  });
});
