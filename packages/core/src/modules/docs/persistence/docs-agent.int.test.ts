import { DocLocation } from '@physalis/contracts';
import { activity, connections, docs, idempotencyKeys, items, refCounters, spaces } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createWorkspace,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the doc from the agent');
});

const key = () => `doc-agent-${randomUUID()}`;

async function grant(input: Partial<AgentGrantInput> = {}, extra = false) {
  const agentActorId = extra ? (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID()}` })).id : fx.agentActorId;
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId, ...input });
}

const space = (id: string = fx.spaceId) => DocLocation.parse({ kind: 'space', id });

async function traces() {
  const [docItems] = await testDb.db.select({ total: count() }).from(items).where(and(eq(items.workspaceId, fx.workspaceId), eq(items.type, 'doc')));
  const [activities] = await testDb.db
    .select({ total: count() })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_doc')));
  const [keys] = await testDb.db
    .select({ total: count() })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'create_doc')));
  const [counter] = await testDb.db
    .select({ next: refCounters.nextNumber })
    .from(refCounters)
    .where(and(eq(refCounters.workspaceId, fx.workspaceId), eq(refCounters.prefix, 'DOC')));
  return { docItems: docItems?.total, activities: activities?.total, keys: keys?.total, nextNumber: counter?.next ?? null };
}

const NOTHING = { docItems: 0, activities: 0, keys: 0, nextNumber: null };

describe('[core:doc-agent-create] createAgentDoc', () => {
  it('[core:doc-agent-create] the agent with a session creates the doc synchronously: ref DOC-n, revision 1, text in the projection, null ydoc, agent author, activity with the session and the trace, and the quota debited', async () => {
    const agent = await grant();

    const result = await core.createAgentDoc({ ...agent.ctx, traceId: TRACE }, { title: '  Agent notes  ', location: space(), contentMd: 'First **text**.' }, key());

    expect(result.replayed).toBe(false);
    expect(result.response).toMatchObject({ ref: 'DOC-1', revision: 1 });
    const [item] = await testDb.db.select().from(items).where(eq(items.id, result.response.id));
    expect(item).toMatchObject({ type: 'doc', title: 'Agent notes', ref: 'DOC-1', revision: 1, authorActorId: fx.agentActorId, archivedAt: null });
    const [row] = await testDb.db.select().from(docs).where(eq(docs.itemId, result.response.id));
    expect(row).toMatchObject({ projectionMd: 'First **text**.', spaceId: fx.spaceId, folderId: null, listId: null, ydoc: null });
    const [entry] = await testDb.db
      .select()
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_doc')));
    expect(entry).toMatchObject({
      actorId: fx.agentActorId,
      itemId: result.response.id,
      before: null,
      after: { id: result.response.id, ref: 'DOC-1', title: 'Agent notes', location: { kind: 'space', id: fx.spaceId } },
      revision: 1,
      traceId: TRACE,
      sessionId: agent.sessionId,
    });
    expect(JSON.stringify(entry?.after)).not.toContain('First');
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.create_doc).toBe(1);
    const read = await core.getDoc(fx.ctx, result.response.ref);
    expect(read).toMatchObject({ title: 'Agent notes', contentMd: 'First **text**.', createdByActorId: fx.agentActorId });
  });

  it('[core:doc-agent-create] creates in a space, in a folder and in a list; the initial text is empty if absent', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const agent = await grant();
    const places = [
      { kind: 'space', id: fx.spaceId, column: 'spaceId' },
      { kind: 'folder', id: folder.id, column: 'folderId' },
      { kind: 'list', id: fx.listId, column: 'listId' },
    ] as const;

    for (const place of places) {
      const { response } = await core.createAgentDoc(agent.ctx, { title: `Doc in ${place.kind}`, location: DocLocation.parse({ kind: place.kind, id: place.id }) }, key());
      const [row] = await testDb.db.select().from(docs).where(eq(docs.itemId, response.id));
      expect(row?.[place.column]).toBe(place.id);
      expect(row?.projectionMd).toBe('');
    }
    expect((await traces()).docItems).toBe(3);
  });

  it('[core:doc-agent-create] the same key returns the same response, with no new doc and no new debit, even at the same time; another request with the key is conflict idempotency', async () => {
    const agent = await grant();
    const idempotencyKey = key();
    const input = { title: 'Only once', location: space(), contentMd: 'Text.' };

    const results = await Promise.all([core.createAgentDoc(agent.ctx, input, idempotencyKey), core.createAgentDoc(agent.ctx, input, idempotencyKey)]);

    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(results[0].response).toEqual(results[1].response);
    expect(await traces()).toEqual({ docItems: 1, activities: 1, keys: 1, nextNumber: 2 });
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.create_doc).toBe(1);
    expect(await domainErrorOf(core.createAgentDoc(agent.ctx, { ...input, contentMd: 'Other.' }, idempotencyKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await traces()).toEqual({ docItems: 1, activities: 1, keys: 1, nextNumber: 2 });
  });

  it('[core:doc-agent-create] the destination is inside the places of the connection: inside it creates, outside is the not_found of the container and leaves nothing', async () => {
    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const listPlace = await grant({ root: { kind: 'list', id: fx.listId } });
    const spacePlace = await grant({ root: { kind: 'space', id: otherSpace.id } }, true);

    expect((await core.createAgentDoc(listPlace.ctx, { title: 'At the root', location: DocLocation.parse({ kind: 'list', id: fx.listId }) }, key())).replayed).toBe(false);
    const before = await traces();
    expect(await domainErrorOf(core.createAgentDoc(listPlace.ctx, { title: 'Outside the place', location: DocLocation.parse({ kind: 'list', id: otherList.list.id }) }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.createAgentDoc(listPlace.ctx, { title: 'Outside the place', location: space() }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.createAgentDoc(spacePlace.ctx, { title: 'Outside the place', location: space() }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect((await core.createAgentDoc(spacePlace.ctx, { title: 'Inside the token', location: space(otherSpace.id) }, key())).replayed).toBe(false);
    expect((await traces()).docItems).toBe((before.docItems ?? 0) + 1);
    expect((await sessionUsage(testDb.db, listPlace.sessionId)).used.create_doc).toBe(1);
    expect((await sessionUsage(testDb.db, spacePlace.sessionId)).used.create_doc).toBe(1);
  });

  it('[core:doc-agent-create] a nonexistent, archived or other-workspace location is not_found of the resource, before debiting and leaving nothing', async () => {
    const agent = await grant();
    const otherWorkspace = await createWorkspace(testDb.db, { name: 'Another workspace' });
    const foreignSpace = await createSpace(testDb.db, { workspaceId: otherWorkspace.id });
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, fx.spaceId));
    const missing = randomUUID();

    const cases = [
      [DocLocation.parse({ kind: 'space', id: missing }), 'space'],
      [DocLocation.parse({ kind: 'space', id: foreignSpace.id }), 'space'],
      [DocLocation.parse({ kind: 'space', id: fx.spaceId }), 'space'],
      [DocLocation.parse({ kind: 'folder', id: missing }), 'folder'],
      [DocLocation.parse({ kind: 'list', id: missing }), 'list'],
    ] as const;
    for (const [location, resource] of cases) {
      expect(await domainErrorOf(core.createAgentDoc(agent.ctx, { title: 'No location', location }, key()))).toEqual({ kind: 'not_found', resource });
    }
    expect(await traces()).toEqual(NOTHING);
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.create_doc).toBe(0);
  });

  it('[core:doc-agent-create] without docs:write in the connection, or in a local_only space, it is forbidden, leaving nothing', async () => {
    const withoutScope = await grant({ scopes: ['tasks:write'] });
    expect(await domainErrorOf(core.createAgentDoc(withoutScope.ctx, { title: 'No scope', location: space() }, key()))).toEqual({ kind: 'forbidden', scope: 'docs:write' });

    const localOnly = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    await core.setSpaceAiPolicy(fx.ctx, localOnly.id, { aiPolicy: 'local_only' }, key());
    const open = await grant({}, true);
    expect(await domainErrorOf(core.createAgentDoc(open.ctx, { title: 'Local', location: space(localOnly.id) }, key()))).toEqual({ kind: 'forbidden' });
    expect(await traces()).toEqual(NOTHING);
    expect((await sessionUsage(testDb.db, open.sessionId)).used.create_doc).toBe(0);
  });

  it('[core:doc-agent-create] the person is forbidden and the agent with a revoked connection or without one too, without reserving a key or leaving anything; the person createDoc stays the same and remains forbidden to the agent', async () => {
    const agent = await grant();
    await testDb.db.update(connections).set({ revokedAt: new Date() }).where(eq(connections.id, agent.tokenId));

    expect(await domainErrorOf(core.createAgentDoc(fx.ctx, { title: 'From the person', location: space() }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.createAgentDoc(agent.ctx, { title: 'Connection revoked', location: space() }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.createAgentDoc({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { title: 'No token', location: space() }, key()))).toEqual({
      kind: 'forbidden',
    });
    expect(await traces()).toEqual(NOTHING);

    const person = await core.createDoc(fx.ctx, { title: 'From the person', location: space(), contentMd: 'Text.' }, key());
    expect(person.response).toMatchObject({ ref: 'DOC-1', revision: 1 });
    const [entry] = await testDb.db
      .select()
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_doc')));
    expect(entry).toMatchObject({ actorId: fx.actorId, sessionId: null });
    const open = await grant({}, true);
    expect(await domainErrorOf(core.createDoc(open.ctx, { title: 'Of the agent', location: space() }, key()))).toEqual({ kind: 'forbidden' });
    expect((await traces()).docItems).toBe(1);
    expect((await sessionUsage(testDb.db, open.sessionId)).used.create_doc).toBe(0);
  });
});
