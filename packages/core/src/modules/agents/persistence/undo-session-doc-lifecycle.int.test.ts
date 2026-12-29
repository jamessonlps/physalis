import { DocLocation } from '@physalis/contracts';
import { activity, items } from '@physalis/db';
import { createCoreFixture, endSession, grantAgentSession, openTestDb, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: Core;
let fx: CoreFixture;

const TRACE = '1af7651916cd43dd8448eb211c80320d';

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
  fx = await createCoreFixture(testDb.db, 'Undo docs lifecycle workspace');
});

type AgentCtx = AgentGrant['ctx'];
const ANY_TEXT: unknown = expect.any(String);
const key = () => randomUUID();
const asAgent = (agent: AgentCtx) => ({ ...agent, traceId: TRACE });
const undo = (sessionId: string, idempotencyKey: string = key()) => core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, idempotencyKey);

async function agentSession(run: (agent: AgentCtx) => Promise<void>): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(asAgent(grant.ctx));
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

async function listWithDocs() {
  const space = (await core.createSpace(fx.ctx, { name: 'Home' }, key())).response.id;
  const list = (await core.createList(fx.ctx, { spaceId: space, name: 'Shopping' }, key())).response.id;
  const doc = async (title: string) => ({ ...(await core.createDoc(fx.ctx, { title, location: DocLocation.parse({ kind: 'list', id: list }), contentMd: `Text of ${title}.` }, key())).response, title });
  return { space, list, doc };
}

const stateOf = async (id: string) =>
  (
    await testDb.db
      .select({ archived: sql<boolean>`${items.archivedAt} is not null`, deleted: sql<boolean>`${items.deletedAt} is not null`, deletedBy: items.deletedByActorId, revision: items.revision })
      .from(items)
      .where(eq(items.id, id))
  )[0];
const undoEntries = () =>
  testDb.db
    .select({ itemId: activity.itemId, actorId: activity.actorId, before: activity.before, after: activity.after, revision: activity.revision, compensatedActivityId: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session')))
    .orderBy(asc(activity.createdAt), asc(activity.id));
async function activityId(sessionId: string, itemId: string, operation: string): Promise<string> {
  const rows = await testDb.db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.sessionId, sessionId), eq(activity.itemId, itemId), eq(activity.operation, operation)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
  const found = rows.at(-1);
  if (found === undefined) throw new Error(`session ${operation} missing`);
  return found.id;
}

describe('[core:agent-doc-session-undo] the session undo of the doc lifecycle', () => {
  it('[core:agent-doc-session-undo] each doc goes back to the state from before the session: archived, sent to the trash, restored from the archive and from the trash', async () => {
    const w = await listWithDocs();
    const archived = await w.doc('Archived by the session');
    const trashed = await w.doc('In Trash by the session');
    const restored = await w.doc('Restored by the session');
    const back = await w.doc('Taken from Trash by the session');
    const both = await w.doc('Archived and sent to Trash');
    await core.archiveDoc(fx.ctx, restored.id, key());
    await core.deleteDoc(fx.ctx, back.id, key());

    const sessionId = await agentSession(async (agent) => {
      await core.agentArchiveDoc(agent, archived.ref, key());
      await core.agentDeleteDoc(agent, trashed.ref, key());
      await core.agentRestoreDoc(agent, restored.ref, key());
      await core.agentRestoreDocFromTrash(agent, back.ref, key());
      await core.agentArchiveDoc(agent, both.ref, key());
      await core.agentDeleteDoc(agent, both.ref, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    const row = (doc: { id: string; ref: string; title: string }, effect: string, reason: string) => ({ docId: doc.id, ref: doc.ref, title: doc.title, effect, reason });
    expect(preview.docs).toEqual([
      row(archived, 'restore', 'archived_by_session'),
      row(trashed, 'restore', 'deleted_by_session'),
      row(restored, 'archive', 'restored_by_session'),
      row(back, 'delete', 'restored_by_session'),
      row(both, 'restore', 'deleted_by_session'),
    ]);

    const { response } = await undo(sessionId);
    expect(response.docs).toEqual(preview.docs);
    expect(await stateOf(archived.id)).toMatchObject({ archived: false, deleted: false, revision: 3 });
    expect(await stateOf(trashed.id)).toMatchObject({ archived: false, deleted: false, revision: 3 });
    expect(await stateOf(restored.id)).toMatchObject({ archived: true, deleted: false, revision: 4 });
    expect(await stateOf(back.id)).toMatchObject({ archived: false, deleted: true, deletedBy: fx.actorId, revision: 4 });
    expect(await stateOf(both.id)).toMatchObject({ archived: false, deleted: false, revision: 4 });

    const entries = await undoEntries();
    expect(entries).toHaveLength(5);
    expect(entries.find((entry) => entry.itemId === both.id)).toMatchObject({
      actorId: fx.actorId,
      revision: 4,
      before: { archivedAt: ANY_TEXT, deletedAt: ANY_TEXT },
      after: { archivedAt: null, deletedAt: null },
      compensatedActivityId: await activityId(sessionId, both.id, 'delete_doc'),
    });
    expect(entries.find((entry) => entry.itemId === back.id)).toMatchObject({ before: { deletedAt: null }, after: { deletedAt: ANY_TEXT } });
    expect(await core.previewUndoAgentSession(fx.ctx, sessionId)).toMatchObject({ docs: [], alreadyUndone: 5 });
    expect((await undo(sessionId)).response).toMatchObject({ docs: [], alreadyUndone: 5 });
  });

  it('[core:agent-doc-session-undo] the doc the session created ends archived and out of the trash; one the person sent to the trash stays there (deleted_after_session)', async () => {
    const w = await listWithDocs();
    let created = { id: '', ref: '', title: '' };
    let kept = { id: '', ref: '', title: '' };
    const sessionId = await agentSession(async (agent) => {
      created = { ...(await core.createAgentDoc(agent, { title: 'Created and in Trash', location: DocLocation.parse({ kind: 'list', id: w.list }), contentMd: 'Text.' }, key())).response, title: 'Created and in Trash' };
      kept = { ...(await core.createAgentDoc(agent, { title: 'Created and deleted by the person', location: DocLocation.parse({ kind: 'list', id: w.list }), contentMd: 'Text.' }, key())).response, title: 'Created and deleted by the person' };
      await core.agentDeleteDoc(agent, created.ref, key());
    });
    await core.deleteDoc(fx.ctx, kept.id, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.docs.map((doc) => [doc.ref, doc.effect, doc.reason])).toEqual([
      [created.ref, 'archive', 'created_by_session'],
      [kept.ref, 'preserve', 'deleted_after_session'],
    ]);
    await undo(sessionId);
    expect(await stateOf(created.id)).toMatchObject({ archived: true, deleted: false });
    expect(await stateOf(kept.id)).toMatchObject({ archived: false, deleted: true });
    const entries = await undoEntries();
    expect(entries).toEqual([
      expect.objectContaining({ itemId: created.id, before: { archivedAt: null, deletedAt: ANY_TEXT }, after: { archivedAt: ANY_TEXT, deletedAt: null }, compensatedActivityId: await activityId(sessionId, created.id, 'create_doc') }),
    ]);
  });

  it('[core:agent-doc-session-undo] a doc whose lifecycle changed after the session stays, and one deleted for good is only its ref; the rest still goes back', async () => {
    const w = await listWithDocs();
    const changed = await w.doc('Changed after');
    const trashedAfter = await w.doc('In Trash after');
    const purged = await w.doc('Permanently deleted');
    const plain = await w.doc('Only archived');
    const sessionId = await agentSession(async (agent) => {
      await core.agentArchiveDoc(agent, changed.ref, key());
      await core.agentArchiveDoc(agent, trashedAfter.ref, key());
      await core.agentDeleteDoc(agent, purged.ref, key());
      await core.agentArchiveDoc(agent, plain.ref, key());
    });
    await core.restoreDoc(fx.ctx, changed.id, key());
    await core.deleteDoc(fx.ctx, trashedAfter.id, key());
    await core.purgeTrashedDoc(fx.ctx, purged.id, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.docs).toEqual([
      { docId: changed.id, ref: changed.ref, title: changed.title, effect: 'preserve', reason: 'changed_after_session' },
      { docId: trashedAfter.id, ref: trashedAfter.ref, title: trashedAfter.title, effect: 'preserve', reason: 'deleted_after_session' },
      { docId: plain.id, ref: plain.ref, title: plain.title, effect: 'restore', reason: 'archived_by_session' },
      { docId: null, ref: purged.ref, title: purged.ref, effect: 'preserve', reason: 'doc_gone' },
    ]);
    const { response } = await undo(sessionId);
    expect(response.docs).toEqual(preview.docs);
    expect(await stateOf(changed.id)).toMatchObject({ archived: false, deleted: false });
    expect(await stateOf(trashedAfter.id)).toMatchObject({ archived: true, deleted: true });
    expect(await stateOf(plain.id)).toMatchObject({ archived: false, deleted: false });
    expect((await undoEntries()).map((entry) => entry.itemId)).toEqual([plain.id]);
  });
});
