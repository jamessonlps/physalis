import { DocLocation } from '@physalis/contracts';
import { activity, items, lists } from '@physalis/db';
import {
  createCoreFixture,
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
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let grant: AgentGrant;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the doc lifecycle by the agent');
});

const ANY_TEXT: unknown = expect.any(String);
const key = () => randomUUID();
const TRACE = '5bf92f3577b34da6a3ce929d0e0e4737';
const LIFECYCLE = ['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'];

const open = async (input: Partial<AgentGrantInput> = {}) => {
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
  return grant;
};
const agentCtx = () => ({ ...grant.ctx, traceId: TRACE });
const usage = async () => (await sessionUsage(testDb.db, grant.sessionId)).used;

async function world() {
  const space = (await core.createSpace(fx.ctx, { name: 'Home' }, key())).response.id;
  const folder = (await core.createFolder(fx.ctx, { spaceId: space, name: 'Construction' }, key())).response.id;
  const list = (await core.createList(fx.ctx, { spaceId: space, folderId: folder, name: 'Shopping' }, key())).response.id;
  const doc = async (title: string) => (await core.createDoc(fx.ctx, { title, location: DocLocation.parse({ kind: 'list', id: list }), contentMd: 'Text.' }, key())).response;
  return { space, folder, list, doc };
}

const lifecycleActivities = () =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, traceId: activity.traceId, itemId: activity.itemId, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.operation, LIFECYCLE), eq(activity.actorId, fx.agentActorId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
const docState = async (id: string) => (await testDb.db.select({ archived: sql<boolean>`${items.archivedAt} is not null`, deleted: sql<boolean>`${items.deletedAt} is not null`, revision: items.revision }).from(items).where(eq(items.id, id)))[0];

describe('[core:agent-doc-archive-delete] the doc lifecycle by the agent', () => {
  it('[core:agent-doc-archive-delete] archives, restores, sends to the trash and restores from it, by ref or id, with the activity of the agent and the two quotas', async () => {
    const w = await world();
    const doc = await w.doc('Minutes');
    await open();

    const archived = await core.agentArchiveDoc(agentCtx(), doc.ref, key());
    expect(archived).toEqual({ replayed: false, response: { id: doc.id, ref: doc.ref, revision: 2, state: 'archived' } });
    expect(await docState(doc.id)).toEqual({ archived: true, deleted: false, revision: 2 });
    expect((await core.agentDeleteDoc(agentCtx(), doc.id, key())).response).toEqual({ id: doc.id, ref: doc.ref, revision: 3, state: 'trash' });
    expect(await docState(doc.id)).toEqual({ archived: true, deleted: true, revision: 3 });
    expect((await core.agentRestoreDocFromTrash(agentCtx(), doc.ref, key())).response).toEqual({ id: doc.id, ref: doc.ref, revision: 4, state: 'archived' });
    expect((await core.agentRestoreDoc(agentCtx(), doc.ref, key())).response).toEqual({ id: doc.id, ref: doc.ref, revision: 5, state: 'active' });
    expect((await core.agentDeleteDoc(agentCtx(), doc.ref, key())).response.state).toBe('trash');
    expect((await core.agentRestoreDocFromTrash(agentCtx(), doc.ref, key())).response.state).toBe('active');

    const base = { actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, itemId: doc.id };
    expect(await lifecycleActivities()).toEqual([
      { ...base, operation: 'archive_doc', revision: 2 },
      { ...base, operation: 'delete_doc', revision: 3 },
      { ...base, operation: 'restore_doc_from_trash', revision: 4 },
      { ...base, operation: 'restore_doc', revision: 5 },
      { ...base, operation: 'delete_doc', revision: 6 },
      { ...base, operation: 'restore_doc_from_trash', revision: 7 },
    ]);
    expect(await usage()).toMatchObject({ archive_doc: 2, delete_doc: 4, update_task: 0, rename: 0 });
    const writes = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    expect(writes.items.map((write) => [write.operation, write.target])).toContainEqual(['archive_doc', expect.objectContaining({ kind: 'doc', id: doc.id })]);
    expect(writes.totals.map((total) => total.operation)).toEqual(expect.arrayContaining(['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash']));
  });

  it('[core:agent-doc-archive-delete] the person\'s refusals hold for the agent, with nothing written or debited; a doc in the trash is not_found to archive', async () => {
    const w = await world();
    const active = await w.doc('Active');
    const trashed = await w.doc('In Trash');
    await core.deleteDoc(fx.ctx, trashed.id, key());
    await open();

    expect(await domainErrorOf(core.agentRestoreDoc(agentCtx(), active.ref, key()))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'not_archived' }] });
    expect(await domainErrorOf(core.agentRestoreDocFromTrash(agentCtx(), active.ref, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'not_in_trash' }] });
    expect(await domainErrorOf(core.agentArchiveDoc(agentCtx(), trashed.ref, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.agentDeleteDoc(agentCtx(), trashed.ref, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    await core.agentArchiveDoc(agentCtx(), active.ref, key());
    expect(await domainErrorOf(core.agentArchiveDoc(agentCtx(), active.ref, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'doc_archived' }] });
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, w.list));
    expect(await domainErrorOf(core.agentRestoreDocFromTrash(agentCtx(), trashed.ref, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'location_archived' }] });
    expect(await domainErrorOf(core.agentRestoreDoc(agentCtx(), active.ref, key()))).toMatchObject({ kind: 'validation', issues: [{ code: 'location_archived' }] });
    expect(await domainErrorOf(core.agentArchiveDoc(agentCtx(), 'DOC-999', key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.agentArchiveDoc(agentCtx(), 'nothing', key()))).toMatchObject({ kind: 'validation' });
    expect(await lifecycleActivities()).toHaveLength(1);
    expect(await usage()).toMatchObject({ archive_doc: 1, delete_doc: 0 });
  });

  it('[core:agent-doc-archive-delete] outside the places of the connection (not_found) and "Local only" (forbidden), archived and in the trash included', async () => {
    const w = await world();
    const doc = await w.doc('Minutes');
    const otherSpace = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const otherList = (await core.createList(fx.ctx, { spaceId: otherSpace, name: 'Over there' }, key())).response.id;
    const far = (await core.createDoc(fx.ctx, { title: 'Far', location: DocLocation.parse({ kind: 'list', id: otherList }), contentMd: '' }, key())).response;
    await core.deleteDoc(fx.ctx, far.id, key());

    await open({ root: { kind: 'space', id: w.space } });
    expect(await domainErrorOf(core.agentRestoreDocFromTrash(agentCtx(), far.ref, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.agentArchiveDoc(agentCtx(), doc.ref, key())).response.state).toBe('archived');
    await endSession(core, fx.ctx, grant.sessionId);

    await open({ root: { kind: 'space', id: otherSpace } });
    expect(await domainErrorOf(core.agentRestoreDoc(agentCtx(), doc.ref, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.agentRestoreDocFromTrash(agentCtx(), far.ref, key())).response.state).toBe('active');
    expect(await usage()).toMatchObject({ archive_doc: 1, delete_doc: 1 });
    await endSession(core, fx.ctx, grant.sessionId);

    await core.setSpaceAiPolicy(fx.ctx, w.space, { aiPolicy: 'local_only' }, key());
    await open();
    expect(await domainErrorOf(core.agentRestoreDoc(agentCtx(), doc.ref, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentDeleteDoc(agentCtx(), doc.ref, key()))).toEqual({ kind: 'forbidden' });
    expect(await usage()).toMatchObject({ archive_doc: 1, delete_doc: 1 });
    expect(await docState(doc.id)).toMatchObject({ archived: true, deleted: false });
  });

  it('[core:agent-doc-archive-delete] idempotency, the scope of the connection (docs:archive) and the person refused', async () => {
    const w = await world();
    const doc = await w.doc('Minutes');
    const other = await w.doc('Other');
    await open();
    const same = key();

    const first = await core.agentArchiveDoc(agentCtx(), doc.ref, same);
    expect(await core.agentArchiveDoc(agentCtx(), doc.ref, same)).toEqual({ replayed: true, response: first.response });
    expect(await domainErrorOf(core.agentArchiveDoc(agentCtx(), other.ref, same))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect((await core.agentDeleteDoc(agentCtx(), other.ref, key())).response.state).toBe('trash');
    expect(await usage()).toMatchObject({ archive_doc: 1, delete_doc: 1 });
    expect(await domainErrorOf(core.agentRestoreDoc(fx.ctx, doc.ref, key()))).toEqual({ kind: 'forbidden' });

    await open({ scopes: ['tasks:write', 'docs:write'] });
    expect(await domainErrorOf(core.agentRestoreDoc(agentCtx(), doc.ref, key()))).toEqual({ kind: 'forbidden', scope: 'docs:archive' });
    expect(await domainErrorOf(core.agentRestoreDocFromTrash(agentCtx(), other.ref, key()))).toEqual({ kind: 'forbidden', scope: 'docs:archive' });
    await open({ scopes: ['docs:archive'] });
    expect((await core.agentRestoreDocFromTrash(agentCtx(), other.ref, key())).response.state).toBe('active');
    expect((await core.agentRestoreDoc(agentCtx(), doc.ref, key())).response.state).toBe('active');
  });
});

describe('[core:agent-doc-list-states] the docs by state', () => {
  it('[core:agent-doc-list-states] active, archived and trash: each doc in one state, with archivedAt, deletedAt and the days left, in the token root, paginated by state', async () => {
    const w = await world();
    const active = await w.doc('Active');
    const archived = await w.doc('Archived');
    const trashed = await w.doc('In Trash');
    const both = await w.doc('Archived and in Trash');
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, trashed.id, key());
    await core.archiveDoc(fx.ctx, both.id, key());
    await core.deleteDoc(fx.ctx, both.id, key());
    const otherSpace = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const outside = (await core.createDoc(fx.ctx, { title: 'Outside', location: DocLocation.parse({ kind: 'space', id: otherSpace }), contentMd: '' }, key())).response;
    await core.archiveDoc(fx.ctx, outside.id, key());

    const refs = (page: { items: readonly { ref: string }[] }) => page.items.map((doc) => doc.ref);
    expect(refs(await core.listDocsInState(fx.ctx, {}, 'active'))).toEqual(expect.arrayContaining([active.ref]));
    expect(refs(await core.listDocsInState(fx.ctx, {}, 'archived'))).toEqual([outside.ref, archived.ref]);
    const trash = await core.listDocsInState(fx.ctx, { listId: w.list }, 'trash');
    expect(refs(trash)).toEqual([both.ref, trashed.ref]);
    expect(trash.items[0]).toMatchObject({ archivedAt: ANY_TEXT, deletedAt: ANY_TEXT, daysLeft: 30 });
    expect(trash.items[1]).toMatchObject({ archivedAt: null, daysLeft: 30 });
    const archivedPage = await core.listDocsInState(fx.ctx, {}, 'archived');
    expect(archivedPage.items[1]).toMatchObject({ archivedAt: ANY_TEXT, deletedAt: null, daysLeft: null });

    await open({ root: { kind: 'space', id: w.space } });
    expect(refs(await core.listDocsInState(agentCtx(), {}, 'archived'))).toEqual([archived.ref]);
    expect(refs(await core.listDocs(agentCtx(), {}))).toEqual([active.ref]);
    expect(await domainErrorOf(core.listDocsInState(agentCtx(), { spaceId: otherSpace }, 'archived'))).toEqual({ kind: 'not_found', resource: 'space' });

    const first = await core.listDocsInState(fx.ctx, { listId: w.list, limit: 1 }, 'trash');
    expect(refs(first)).toEqual([both.ref]);
    expect(refs(await core.listDocsInState(fx.ctx, { listId: w.list, limit: 1, cursor: first.nextCursor }, 'trash'))).toEqual([trashed.ref]);
    expect(await domainErrorOf(core.listDocsInState(fx.ctx, { listId: w.list, cursor: first.nextCursor }, 'archived'))).toMatchObject({ kind: 'validation', issues: [{ code: 'cursor_query_mismatch' }] });
  });
});
