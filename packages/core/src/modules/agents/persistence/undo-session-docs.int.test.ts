import { DocLocation } from '@physalis/contracts';
import { activity, agentSessions, docs, items, lists } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  domainErrorOf,
  endSession,
  grantAgentSession,
  holdLock,
  openTestDb,
  waitFor,
  waitingSessions,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: Core;
let fx: CoreFixture;

const TRACE = '0af7651916cd43dd8448eb211c80319c';

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 });
  core = opened.core;
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo docs workspace');
});

type AgentCtx = AgentGrant['ctx'];

const key = () => randomUUID();

async function agentSession(run: (agent: AgentCtx) => Promise<void>, agentActorId: string = fx.agentActorId): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

const where = (kind: 'space' | 'folder' | 'list', id: string) => DocLocation.parse({ kind, id });

async function personDoc(title: string, location: DocLocation = where('space', fx.spaceId)) {
  return (await core.createDoc(fx.ctx, { title, location, contentMd: "The person's text." }, key())).response;
}

function undo(sessionId: string, idempotencyKey: string = key()) {
  return core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, idempotencyKey);
}

async function docRow(id: string) {
  const [row] = await testDb.db
    .select({ archivedAt: items.archivedAt, revision: items.revision, updatedAt: items.updatedAt, title: items.title, projectionMd: docs.projectionMd })
    .from(items)
    .innerJoin(docs, eq(docs.itemId, items.id))
    .where(eq(items.id, id));
  if (row === undefined) throw new Error('doc missing');
  return row;
}

async function undoEntries() {
  return testDb.db
    .select({
      itemId: activity.itemId,
      actorId: activity.actorId,
      sessionId: activity.sessionId,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
      compensatedActivityId: activity.compensatedActivityId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session')))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function createActivityOf(sessionId: string, docId: string): Promise<string> {
  const [row] = await testDb.db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.sessionId, sessionId), eq(activity.operation, 'create_doc'), eq(activity.itemId, docId)));
  if (row === undefined) throw new Error('session create_doc missing');
  return row.id;
}

const isArchived = async (table: 'spaces' | 'folders' | 'lists', id: string) =>
  (await testDb.pool.query<{ archived: boolean }>(`SELECT archived_at IS NOT NULL AS archived FROM ${table} WHERE id = $1`, [id])).rows[0]?.archived;

describe('[core:undo-docs] the session\'s docs', () => {
  it('[core:undo-docs] the preview and the application archive the created doc (even attached and edited later) and keep what already existed, in first-touch order', async () => {
    const existing = await personDoc('Old doc');
    let created = { id: '', ref: '' };
    let untouchedByPerson = { id: '', ref: '' };
    const sessionId = await agentSession(async (agent) => {
      await core.appendToDoc(agent, existing.id, { contentMd: 'Appended by the agent.' }, key());
      await core.editDoc(agent, existing.id, { edits: [{ oldText: "The person's text.", newText: 'Text edited.' }] }, key());
      created = (await core.createAgentDoc(agent, { title: 'Created by the agent', location: where('space', fx.spaceId), contentMd: 'Initial text.' }, key())).response;
      await core.appendToDoc(agent, created.ref, { contentMd: 'More text.' }, key());
      untouchedByPerson = (await core.createAgentDoc(agent, { title: 'Another created', location: where('list', fx.listId) }, key())).response;
    });
    await core.renameDoc(fx.ctx, created.ref, { title: 'Renamed by the person' }, key());
    const before = await docRow(created.id);

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.docs).toEqual([
      { docId: existing.id, ref: existing.ref, title: 'Old doc', effect: 'restore', reason: 'doc_text_by_session', detail: { kind: 'doc_text', hunks: 2 } },
      { docId: created.id, ref: created.ref, title: 'Renamed by the person', effect: 'archive', reason: 'created_by_session' },
      { docId: untouchedByPerson.id, ref: untouchedByPerson.ref, title: 'Another created', effect: 'archive', reason: 'created_by_session' },
    ]);
    expect(preview.alreadyUndone).toBe(0);
    expect((await docRow(created.id)).archivedAt).toBeNull();

    const { response, replayed } = await undo(sessionId);

    expect(replayed).toBe(false);
    expect(response.docs).toEqual(preview.docs);
    const after = await docRow(created.id);
    expect(after.archivedAt).not.toBeNull();
    expect(after).toMatchObject({ revision: before.revision, updatedAt: before.updatedAt, title: before.title, projectionMd: before.projectionMd });
    expect((await docRow(untouchedByPerson.id)).archivedAt).not.toBeNull();
    const kept = await docRow(existing.id);
    expect(kept.archivedAt).toBeNull();
    const entries = await undoEntries();
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({
      itemId: created.id,
      actorId: fx.actorId,
      sessionId: null,
      before: { archivedAt: null },
      revision: null,
      traceId: TRACE,
      compensatedActivityId: await createActivityOf(sessionId, created.id),
    });
    expect(entries[0]?.after).toEqual({ archivedAt: after.archivedAt?.toISOString() });
    const [undoOperation] = await testDb.pool.query<{ id: string; payload: unknown; actor_id: string; session_id: string | null }>(
      `SELECT id, payload, actor_id, session_id FROM doc_operations WHERE doc_item_id = $1 AND kind = 'undo'`,
      [existing.id],
    ).then((result) => result.rows);
    expect(undoOperation).toMatchObject({ payload: { sessionId }, actor_id: fx.actorId, session_id: null });
    const textEntries = entries.filter((entry) => entry.itemId === existing.id);
    expect(textEntries).toHaveLength(2);
    for (const entry of textEntries) expect(entry).toMatchObject({ actorId: fx.actorId, sessionId: null, revision: null, after: { operationId: undoOperation?.id } });
    expect(await domainErrorOf(core.getDoc(fx.ctx, created.ref))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.listDocs(fx.ctx, {})).items.map((doc) => doc.id)).toEqual([existing.id]);
    expect((await core.getDoc(fx.ctx, existing.id)).contentMd).toBe("The person's text.");
  });

  it('[core:undo-docs] repeating with the same key returns the stored response; with another key only the kept doc comes back, and the compensation is a single one', async () => {
    const existing = await personDoc('Old doc');
    let created = { id: '', ref: '' };
    const sessionId = await agentSession(async (agent) => {
      await core.appendToDoc(agent, existing.ref, { contentMd: 'Text.' }, key());
      created = (await core.createAgentDoc(agent, { title: 'Created', location: where('space', fx.spaceId) }, key())).response;
    });
    const idempotencyKey = key();

    const first = await undo(sessionId, idempotencyKey);
    const same = await undo(sessionId, idempotencyKey);
    const other = await undo(sessionId);
    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(first.replayed).toBe(false);
    expect(same).toEqual({ response: first.response, replayed: true });
    expect(other.response.docs).toEqual([]);
    expect(other.response.alreadyUndone).toBe(2);
    expect(preview).toEqual(other.response);
    expect((await undoEntries()).map((entry) => entry.itemId)).toEqual([created.id, existing.id]);
    const undoOperations = await testDb.pool.query(`SELECT id FROM doc_operations WHERE doc_item_id = $1 AND kind = 'undo'`, [existing.id]);
    expect(undoOperations.rowCount).toBe(1);
  });

  it('[core:undo-docs] a doc created by the session and archived from outside stays out and does not count; a deleted one stays in the "Trash" (deleted_after_session, since Nov 27, 2026)', async () => {
    let archivedByPerson = '';
    let deleted = '';
    const sessionId = await agentSession(async (agent) => {
      archivedByPerson = (await core.createAgentDoc(agent, { title: 'Archived from outside', location: where('space', fx.spaceId) }, key())).response.id;
      deleted = (await core.createAgentDoc(agent, { title: 'Deleted', location: where('space', fx.spaceId) }, key())).response.id;
    });
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archivedByPerson));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted));

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.docs.map((doc) => [doc.docId, doc.effect, doc.reason])).toEqual([[deleted, 'preserve', 'deleted_after_session']]);
    expect(preview.alreadyUndone).toBe(0);
    expect((await undo(sessionId)).response.docs).toEqual(preview.docs);
    expect(await undoEntries()).toEqual([]);
  });

  it('[core:undo-docs] the container created by the session with a preserved doc stays; with only docs archived by the undo, the doc and the container are archived', async () => {
    const ids = { keptSpace: '', keptList: '', emptySpace: '', emptyList: '', emptyFolder: '', keptDoc: '', createdDoc: '', folderDoc: '' };
    const sessionId = await agentSession(async (agent) => {
      ids.keptSpace = (await core.createSpace(agent, { name: 'Space with old doc' }, key())).response.id;
      ids.keptList = (await core.createList(agent, { spaceId: ids.keptSpace, name: 'List with doc created' }, key())).response.id;
      ids.emptySpace = (await core.createSpace(agent, { name: 'Space with only session docs' }, key())).response.id;
      ids.emptyFolder = (await core.createFolder(agent, { spaceId: ids.emptySpace, name: 'Folder' }, key())).response.id;
      ids.emptyList = (await core.createList(agent, { spaceId: ids.emptySpace, folderId: ids.emptyFolder, name: 'List' }, key())).response.id;
      ids.createdDoc = (await core.createAgentDoc(agent, { title: 'Doc in the list', location: where('list', ids.keptList) }, key())).response.id;
      ids.folderDoc = (await core.createAgentDoc(agent, { title: 'Doc in folder', location: where('folder', ids.emptyFolder) }, key())).response.id;
      await core.createAgentDoc(agent, { title: 'Doc in the list of the folder', location: where('list', ids.emptyList) }, key());
      await core.createAgentDoc(agent, { title: 'Doc in the space', location: where('space', ids.emptySpace) }, key());
      ids.keptDoc = (await personDoc("The person's doc", where('space', ids.keptSpace))).id;
      await core.appendToDoc(agent, ids.keptDoc, { contentMd: 'Agent text.' }, key());
    });

    const { response } = await undo(sessionId);

    expect(response.containers.map((container) => [container.id, container.effect, container.reason])).toEqual([
      [ids.keptList, 'archive', 'created_by_session'],
      [ids.emptyList, 'archive', 'created_by_session'],
      [ids.emptyFolder, 'archive', 'created_by_session'],
      [ids.keptSpace, 'preserve', 'container_not_empty'],
      [ids.emptySpace, 'archive', 'created_by_session'],
    ]);
    expect(response.docs.map((doc) => [doc.effect, doc.reason])).toEqual([
      ['archive', 'created_by_session'],
      ['archive', 'created_by_session'],
      ['archive', 'created_by_session'],
      ['archive', 'created_by_session'],
      ['restore', 'doc_text_by_session'],
    ]);
    expect(await isArchived('spaces', ids.keptSpace)).toBe(false);
    expect(await isArchived('lists', ids.keptList)).toBe(true);
    for (const [table, id] of [['spaces', ids.emptySpace], ['folders', ids.emptyFolder], ['lists', ids.emptyList]] as const) expect(await isArchived(table, id)).toBe(true);
    expect((await docRow(ids.keptDoc)).archivedAt).toBeNull();
    expect((await docRow(ids.createdDoc)).archivedAt).not.toBeNull();
    expect((await docRow(ids.folderDoc)).archivedAt).not.toBeNull();
  });

  it('[core:undo-docs] the preview only reads: it does not lock nor write, and applies with the active session; an agent is forbidden and another session of the workspace does not appear', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const doc = (await core.createAgentDoc(grant.ctx, { title: 'In progress', location: where('space', fx.spaceId) }, key())).response;

    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);

    expect(preview.docs).toEqual([{ docId: doc.id, ref: doc.ref, title: 'In progress', effect: 'archive', reason: 'created_by_session' }]);
    expect(await undoEntries()).toEqual([]);
    expect(await domainErrorOf(core.previewUndoAgentSession(grant.ctx, grant.sessionId))).toEqual({ kind: 'forbidden' });
    const otherSession = await agentSession(async () => {}, (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Another ${randomUUID()}` })).id);
    expect((await core.previewUndoAgentSession(fx.ctx, otherSession)).docs).toEqual([]);
  });
});

describe('[core:undo-docs] undo and doc creation in the session\'s container', () => {
  async function emptyListSession(): Promise<{ sessionId: string; listId: string }> {
    let listId = '';
    const sessionId = await agentSession(async (agent) => {
      listId = (await core.createList(agent, { spaceId: fx.spaceId, name: 'Contested' }, key())).response.id;
    });
    return { sessionId, listId };
  }

  async function waitForWaiting(total: number, description: string): Promise<void> {
    await waitFor(
      async () =>
        (await waitingSessions(testDb.pool, 'transactionid')) +
          (await waitingSessions(testDb.pool, 'tuple')) +
          (await waitingSessions(testDb.pool, 'advisory')) ===
        total,
      { timeoutMs: 10_000, description },
    );
  }

  type Creator = { readonly name: string; readonly create: (listId: string) => Promise<unknown> };

  async function creators(): Promise<Creator[]> {
    const second = await grantAgentSession(testDb.db, {
      ctx: fx.ctx,
      agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Second ${randomUUID()}` })).id,
    });
    return [
      { name: 'createDoc by the person', create: (listId) => core.createDoc(fx.ctx, { title: 'Entered', location: where('list', listId) }, key()) },
      { name: 'createAgentDoc from another session', create: (listId) => core.createAgentDoc(second.ctx, { title: 'Entered', location: where('list', listId) }, key()) },
    ];
  }

  it('[core:undo-docs] the creation goes in first: the doc stays and the container is kept', async () => {
    for (const creator of await creators()) {
      const { sessionId, listId } = await emptyListSession();
      const held = await holdLock(testDb.db, (tx) => tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, sessionId)).for('update'));
      const undoing = undo(sessionId);
      await waitForWaiting(1, 'the undo waiting for the session');

      await creator.create(listId);
      await held.release();
      const { response } = await undoing;

      expect(response.containers, creator.name).toEqual([{ kind: 'list', id: listId, name: 'Contested', effect: 'preserve', reason: 'container_not_empty' }]);
      expect(await isArchived('lists', listId)).toBe(false);
      expect((await core.listDocs(fx.ctx, { listId })).items.map((doc) => doc.title)).toEqual(['Entered']);
    }
  });

  it('[core:undo-docs] the undo goes in first: the container is archived and the doc creation gets not_found', async () => {
    for (const creator of await creators()) {
      const { sessionId, listId } = await emptyListSession();
      const held = await holdLock(testDb.db, (tx) => tx.select({ id: lists.id }).from(lists).where(eq(lists.id, listId)).for('update'));
      const undoing = undo(sessionId);
      await waitForWaiting(1, 'the undo waiting for the list');
      const creating = domainErrorOf(creator.create(listId));
      await waitForWaiting(2, 'the doc creation waiting for the structural lock');

      await held.release();
      const { response } = await undoing;

      expect(await creating, creator.name).toEqual({ kind: 'not_found', resource: 'list' });
      expect(response.containers).toEqual([{ kind: 'list', id: listId, name: 'Contested', effect: 'archive', reason: 'created_by_session' }]);
      expect(await isArchived('lists', listId)).toBe(true);
      expect((await core.listDocs(fx.ctx, {})).items).toEqual([]);
    }
  });
});
