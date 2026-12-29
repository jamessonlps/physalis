import { DocId, DocLocation, WorkspaceId } from '@physalis/contracts';
import { activity, items } from '@physalis/db';
import {
  createAttachment,
  createChatConversation,
  createCoreFixture,
  createFavorite,
  createImportJob,
  createImportNote,
  createLink,
  createProjectionState,
  createTag,
  createTaskViaCore,
  domainErrorOf,
  endSession,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  insertChatMessage,
  insertChunkRow,
  insertDocOperationRow,
  insertFileRow,
  insertNotificationRow,
  insertReminderRow,
  openTestDb,
  sessionUsage,
  tagItem,
  waitFor,
  waitingSessions,
  collabStoreInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA } from '../../../queue/index.ts';
import { lockWorkspaceStructure, PersistenceError } from '../../../shared/persistence/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { workspacesWithExpiredTrash } from '../../tasks/index.ts';
import type { CollabStore } from '../domain/collab.ts';
import { createCollabStore } from './collab-store.ts';
import { purgeExpiredTrashDocs, resolveDocCloseQueue } from './doc-trash.ts';

let testDb: TestDb;
let boss: PgBoss;
let core: ApiCore;
let store: CollabStore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
  store = createCollabStore(testDb.db);
});

afterAll(async () => {
  await store.close();
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace from Trash of docs');
});

const key = () => randomUUID();
const TRACE = '0af7651916cd43dd8448eb211c80319c';
const inSpace = () => DocLocation.parse({ kind: 'space', id: fx.spaceId });

async function makeDoc(title: string, contentMd = 'Doc text.'): Promise<{ id: string; ref: string; revision: number }> {
  return (await core.createDoc(fx.ctx, { title, location: inSpace(), contentMd }, key())).response;
}

async function rowOf(id: string) {
  const [row] = await testDb.db
    .select({ archivedAt: items.archivedAt, deletedAt: items.deletedAt, deletedBy: items.deletedByActorId, revision: items.revision })
    .from(items)
    .where(eq(items.id, id));
  return row;
}

async function entries(operation: string, itemId: string) {
  return testDb.db
    .select({ actorId: activity.actorId, before: activity.before, after: activity.after, revision: activity.revision, traceId: activity.traceId, sessionId: activity.sessionId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, operation), eq(activity.itemId, itemId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function closeJobs(docId: string): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'doc-ops' AND data ->> 'docItemId' = $1 AND data -> 'operationId' = 'null'::jsonb`,
    [docId],
  );
  return result.rows[0]?.total ?? 0;
}

async function age(days: number, id: string): Promise<void> {
  await testDb.pool.query(`UPDATE items SET deleted_at = now() - ($1 || ' days')::interval WHERE id = $2`, [String(days), id]);
}

async function count(sqlText: string, params: unknown[]): Promise<number> {
  const result = await testDb.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${sqlText}`, params);
  return Number(result.rows[0]?.n ?? '0');
}

const keyRows = async () => (await idempotencyEntries(testDb.db, fx.workspaceId)).length;

describe('[core:doc-archive] the person archives a doc', () => {
  it('[core:doc-archive] archiving raises the revision, writes archive_doc, enqueues the collab closing and the doc goes to the archived list; the restore of today brings it back', async () => {
    const doc = await makeDoc('Plan');

    const { response, replayed } = await core.archiveDoc({ ...fx.ctx, traceId: TRACE }, doc.ref.toLowerCase(), key());

    expect(replayed).toBe(false);
    const row = await rowOf(doc.id);
    expect(response).toEqual({ id: doc.id, ref: doc.ref, revision: doc.revision + 1, archivedAt: row?.archivedAt?.toISOString() });
    expect(row).toMatchObject({ deletedAt: null, revision: doc.revision + 1 });
    expect(await entries('archive_doc', doc.id)).toEqual([
      { actorId: fx.actorId, before: { archivedAt: null }, after: { archivedAt: response.archivedAt }, revision: doc.revision + 1, traceId: TRACE, sessionId: null },
    ]);
    expect(await closeJobs(doc.id)).toBe(1);
    const archived = await core.listArchivedDocs(fx.ctx, {});
    expect(archived.items.map((item) => [item.id, item.archivedByActorId])).toEqual([[doc.id, fx.actorId]]);

    const restored = await core.restoreDoc(fx.ctx, doc.id, key());
    expect(restored.response.revision).toBe(doc.revision + 2);
    expect((await core.getDoc(fx.ctx, doc.id)).contentMd).toBe('Doc text.');
  });

  it('[core:doc-archive] the archived one is doc_archived, the one in the trash, the missing one and the one from another workspace are not_found, and a bad locator is validation, all writing nothing', async () => {
    const archived = await makeDoc('Already archived');
    await core.archiveDoc(fx.ctx, archived.id, key());
    const trashed = await makeDoc('In Trash');
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const before = await keyRows();
    const revisions = [(await rowOf(archived.id))?.revision, (await rowOf(trashed.id))?.revision];

    expect(await domainErrorOf(core.archiveDoc(fx.ctx, archived.id, key()))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'doc_archived' }] });
    expect(await domainErrorOf(core.archiveDoc(fx.ctx, trashed.ref, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.archiveDoc(fx.ctx, 'DOC-999999', key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.archiveDoc(stranger.ctx, archived.id, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.archiveDoc(fx.ctx, 'loose text', key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });

    expect(await keyRows()).toBe(before);
    expect([(await rowOf(archived.id))?.revision, (await rowOf(trashed.id))?.revision]).toEqual(revisions);
    expect(await entries('archive_doc', archived.id)).toHaveLength(1);
  });

  it('[core:doc-archive] the agent is forbidden in the four writes, before the key and with no debit', async () => {
    const doc = await makeDoc('Of the agent, not');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const before = await keyRows();
    const usage = await sessionUsage(testDb.db, grant.sessionId);

    const writes = [
      () => core.archiveDoc(grant.ctx, doc.id, key()),
      () => core.deleteDoc(grant.ctx, doc.id, key()),
      () => core.restoreDocFromTrash(grant.ctx, doc.id, key()),
      () => core.purgeTrashedDoc(grant.ctx, doc.id, key()),
    ];
    for (const write of writes) expect(await domainErrorOf(write())).toEqual({ kind: 'forbidden' });

    expect(await keyRows()).toBe(before);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
    expect(await rowOf(doc.id)).toMatchObject({ archivedAt: null, deletedAt: null, revision: doc.revision });
  });

  it('[core:doc-archive] the repeat with the same key returns the stored response, without a new effect; another doc with the same key is conflict idempotency', async () => {
    const doc = await makeDoc('Repeated');
    const other = await makeDoc('Another');
    const sameKey = key();
    const first = await core.archiveDoc(fx.ctx, doc.id, sameKey);

    const again = await core.archiveDoc(fx.ctx, doc.id, sameKey);

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await entries('archive_doc', doc.id)).toHaveLength(1);
    expect(await closeJobs(doc.id)).toBe(1);
    expect(await domainErrorOf(core.archiveDoc(fx.ctx, other.id, sameKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:doc-archive] without a queue in the core the write goes on without the closing job; a queue that fails to open resolves to null', async () => {
    const bare = createCore(testDb.db);
    const doc = await makeDoc('No queue');

    expect((await bare.archiveDoc(fx.ctx, doc.id, key())).response.revision).toBe(doc.revision + 1);
    expect(await closeJobs(doc.id)).toBe(0);
    expect(await resolveDocCloseQueue(() => Promise.reject(new Error('queue down')))).toBeNull();
  });
});

describe('[core:doc-trash-delete-restore] the person sends a doc to the trash and restores it', () => {
  it('[core:doc-trash-delete-restore] deleting marks the instant and the actor, raises the revision, writes delete_doc and enqueues the closing; restoring undoes it, writes restore_doc_from_trash and indexes again', async () => {
    const doc = await makeDoc('To the Trash');

    const deleted = await core.deleteDoc({ ...fx.ctx, traceId: TRACE }, doc.ref, key());

    const row = await rowOf(doc.id);
    expect(deleted).toEqual({ response: { id: doc.id, ref: doc.ref, revision: doc.revision + 1, deletedAt: row?.deletedAt?.toISOString() }, replayed: false });
    expect(row).toMatchObject({ deletedBy: fx.actorId, archivedAt: null });
    expect(await entries('delete_doc', doc.id)).toEqual([
      { actorId: fx.actorId, before: { deletedAt: null }, after: { deletedAt: deleted.response.deletedAt }, revision: doc.revision + 1, traceId: TRACE, sessionId: null },
    ]);
    expect(await closeJobs(doc.id)).toBe(1);
    expect(await domainErrorOf(core.deleteDoc(fx.ctx, doc.id, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);

    const restored = await core.restoreDocFromTrash(fx.ctx, doc.id, key());

    expect(restored).toEqual({ response: { id: doc.id, ref: doc.ref, revision: doc.revision + 2 }, replayed: false });
    expect(await rowOf(doc.id)).toMatchObject({ deletedAt: null, deletedBy: null, archivedAt: null, revision: doc.revision + 2 });
    expect(await entries('restore_doc_from_trash', doc.id)).toEqual([
      { actorId: fx.actorId, before: { deletedAt: deleted.response.deletedAt }, after: { deletedAt: null }, revision: doc.revision + 2, traceId: null, sessionId: null },
    ]);
    expect(await count(`${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND singleton_key = $1`, [doc.id])).toBe(1);
    expect((await core.getDoc(fx.ctx, doc.id)).contentMd).toBe('Doc text.');
  });

  it('[core:doc-trash-delete-restore] the archived doc can be deleted and comes back archived: out of the archived list while in the trash, back in it after', async () => {
    const doc = await makeDoc('Archived and deleted');
    await core.archiveDoc(fx.ctx, doc.id, key());
    expect((await core.listArchivedDocs(fx.ctx, {})).total).toBe(1);

    await core.deleteDoc(fx.ctx, doc.id, key());
    expect((await core.listArchivedDocs(fx.ctx, {})).total).toBe(0);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, doc.id, key()))).toEqual({ kind: 'not_found', resource: 'doc' });

    await core.restoreDocFromTrash(fx.ctx, doc.id, key());

    expect((await rowOf(doc.id))?.archivedAt).not.toBeNull();
    expect((await core.listArchivedDocs(fx.ctx, {})).items.map((item) => item.id)).toEqual([doc.id]);
    expect(await domainErrorOf(core.getDoc(fx.ctx, doc.id))).toEqual({ kind: 'not_found', resource: 'doc' });
  });

  it('[core:doc-trash-delete-restore] restoring: the active, the archived only and the expired one are not_in_trash; the archived location is location_archived; the missing one is not_found; nothing is written', async () => {
    const active = await makeDoc('Active');
    const archived = await makeDoc('Only archived');
    await core.archiveDoc(fx.ctx, archived.id, key());
    const expired = await makeDoc('Expired');
    await core.deleteDoc(fx.ctx, expired.id, key());
    await age(31, expired.id);
    const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder to be archived' }, key())).response;
    const hidden = (await core.createDoc(fx.ctx, { title: 'In the folder', location: { kind: 'folder', id: folder.id } }, key())).response;
    await core.deleteDoc(fx.ctx, hidden.id, key());
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [folder.id]);
    const before = await keyRows();

    const notInTrash = { kind: 'validation', issues: [{ path: ['doc'], code: 'not_in_trash' }] };
    expect(await domainErrorOf(core.restoreDocFromTrash(fx.ctx, active.id, key()))).toEqual(notInTrash);
    expect(await domainErrorOf(core.restoreDocFromTrash(fx.ctx, archived.id, key()))).toEqual(notInTrash);
    expect(await domainErrorOf(core.restoreDocFromTrash(fx.ctx, expired.id, key()))).toEqual(notInTrash);
    expect(await domainErrorOf(core.restoreDocFromTrash(fx.ctx, hidden.id, key()))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'location_archived' }] });
    expect(await domainErrorOf(core.restoreDocFromTrash(fx.ctx, 'DOC-999999', key()))).toEqual({ kind: 'not_found', resource: 'doc' });

    expect(await keyRows()).toBe(before);
    expect((await rowOf(hidden.id))?.deletedAt).not.toBeNull();
  });

  it('[core:doc-trash-delete-restore] the doc created by a session that the person sent to the trash is left as it is by the session undo (no archiving, preserve deleted_after_session in the preview since 27/11/2026), and comes back from the trash', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = (await core.createAgentDoc(grant.ctx, { title: 'From the session', location: inSpace(), contentMd: 'From the agent.' }, key())).response;
    const kept = (await core.createAgentDoc(grant.ctx, { title: 'From the session, stays active', location: inSpace() }, key())).response;
    await core.deleteDoc(fx.ctx, created.id, key());
    const trashed = await rowOf(created.id);
    await endSession(core, fx.ctx, grant.sessionId);

    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    await core.undoAgentSession(fx.ctx, grant.sessionId, key());

    expect(preview.docs.map((doc) => [doc.ref, doc.effect, doc.reason])).toEqual([
      [created.ref, 'preserve', 'deleted_after_session'],
      [kept.ref, 'archive', 'created_by_session'],
    ]);
    expect(await rowOf(created.id)).toEqual(trashed);
    expect(await entries('archive_doc', created.id)).toEqual([]);
    expect((await core.restoreDocFromTrash(fx.ctx, created.id, key())).response.revision).toBe((trashed?.revision ?? 0) + 1);
    expect((await core.getDoc(fx.ctx, created.id)).contentMd).toBe('From the agent.');
  });

  it('[core:doc-trash-delete-restore] when the closing job cannot be written, archiving and deleting still commit (only the savepoint is undone)', async () => {
    const failing = createCore(testDb.db, { jobQueue: { enqueueInTransaction: () => Promise.reject(new Error('queue down')) }, indexDebounceSeconds: 0 });
    const archived = await makeDoc('Archived without queue');
    const trashed = await makeDoc('Deleted without queue');

    await failing.archiveDoc(fx.ctx, archived.id, key());
    await failing.deleteDoc(fx.ctx, trashed.id, key());

    expect((await rowOf(archived.id))?.archivedAt).not.toBeNull();
    expect((await rowOf(trashed.id))?.deletedAt).not.toBeNull();
    expect(await entries('archive_doc', archived.id)).toHaveLength(1);
    expect(await entries('delete_doc', trashed.id)).toHaveLength(1);
  });

  it('[core:doc-trash-delete-restore] the repeat of delete and of restore returns the stored response, with no new activity', async () => {
    const doc = await makeDoc('Repeat');
    const deleteKey = key();
    const restoreKey = key();
    const deleted = await core.deleteDoc(fx.ctx, doc.id, deleteKey);
    expect(await core.deleteDoc(fx.ctx, doc.id, deleteKey)).toEqual({ response: deleted.response, replayed: true });
    const restored = await core.restoreDocFromTrash(fx.ctx, doc.id, restoreKey);
    expect(await core.restoreDocFromTrash(fx.ctx, doc.id, restoreKey)).toEqual({ response: restored.response, replayed: true });

    expect(await entries('delete_doc', doc.id)).toHaveLength(1);
    expect(await entries('restore_doc_from_trash', doc.id)).toHaveLength(1);
  });
});

async function dependents(docId: string, docRef: string) {
  const base = { workspaceId: fx.workspaceId };
  const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Neighbor of the doc' });
  const tag = await createTag(testDb.db, { ...base, name: `Tag ${randomUUID().slice(0, 6)}` });
  await tagItem(testDb.db, { ...base, itemId: docId, tagId: tag.id });
  await createFavorite(testDb.db, { ...base, actorId: fx.actorId, itemId: docId });
  const reminder = await insertReminderRow(testDb.db, { ...base, itemId: task.id, authorActorId: fx.actorId });
  await insertNotificationRow(testDb.db, { ...base, recipientActorId: fx.actorId, itemId: docId, reminderId: reminder.id });
  await createLink(testDb.db, { ...base, fromItemId: docId, toItemId: task.id, authorActorId: fx.actorId });
  await createLink(testDb.db, { ...base, fromItemId: task.id, toItemId: docId, kind: 'mentions', category: 'extracted' });
  const { file } = await insertFileRow(testDb.db, { ...base, authorActorId: fx.actorId, state: 'available', sizeBytes: 10, sha256: 'b'.repeat(64), availableAt: new Date(Date.now() + 60_000) });
  await createAttachment(testDb.db, { ...base, ownerItemId: docId, ownerItemType: 'doc', fileItemId: file.itemId, authorActorId: fx.actorId });
  await insertChunkRow(testDb.db, { ...base, itemId: docId });
  await createProjectionState(testDb.db, { ...base, itemId: docId });
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const job = await createImportJob(testDb.db, { ...base, sessionId: grant.sessionId, agentActorId: fx.agentActorId });
  const note = await createImportNote(testDb.db, { ...base, importJobId: job.id, status: 'imported', targetItemId: docId, errorCode: null, kind: 'doc' });
  await testDb.pool.query('INSERT INTO import_unresolved_links (workspace_id, import_job_id, from_note_id, target) VALUES ($1, $2, $3, $4)', [fx.workspaceId, job.id, note.id, 'target']);
  await insertDocOperationRow(testDb.db, { ...base, docItemId: docId, actorId: fx.agentActorId });
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Chat' });
  const answer = await insertChatMessage(testDb.db, {
    workspaceId: fx.workspaceId,
    conversationItemId: item.id,
    role: 'assistant',
    parts: [
      { type: 'text', text: 'See [1].' },
      { type: 'citations', items: [{ n: 1, kind: 'doc', ref: docRef, title: 'Secret Title of the doc', revision: 1, excerpt: 'secret passage', where: 'Space', fileId: null }] },
    ],
  });
  return { fileId: file.itemId, answerId: answer.id };
}

const DEPENDENT_TABLES = ['chunks', 'projection_state', 'item_tags', 'favorites', 'notifications', 'attachments', 'doc_operations', 'docs'] as const;

describe('[core:doc-trash-purge] the purge and the permanent deletion erase the doc and what depends on it', () => {
  it('[core:doc-trash-purge] after 30 days the purge erases the doc and each dependent; the activity keeps only the ref and purge_doc is written; before that, nothing goes', async () => {
    const doc = await makeDoc('Secret Title of the doc', 'Secret content');
    const { fileId, answerId } = await dependents(doc.id, doc.ref);
    await core.deleteDoc(fx.ctx, doc.id, key());

    expect(await purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
    expect(await count('items WHERE id = $1', [doc.id])).toBe(1);
    expect(await workspacesWithExpiredTrash(testDb.db, new Date())).not.toContain(fx.workspaceId);

    await age(31, doc.id);
    expect(await workspacesWithExpiredTrash(testDb.db, new Date())).toContain(fx.workspaceId);
    expect(await purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date(), { batchSize: 1 })).toEqual({ purged: 1 });

    expect(await count('items WHERE id = $1', [doc.id])).toBe(0);
    for (const table of DEPENDENT_TABLES) {
      const column = table === 'attachments' ? 'owner_item_id' : table === 'doc_operations' ? 'doc_item_id' : 'item_id';
      expect([table, await count(`${table} WHERE ${column} = $1`, [doc.id])]).toEqual([table, 0]);
    }
    expect(await count('links WHERE from_item_id = $1 OR to_item_id = $1', [doc.id])).toBe(0);
    expect(await count('import_notes WHERE target_item_id = $1', [doc.id])).toBe(0);
    expect(await count('items WHERE id = $1', [fileId])).toBe(1);
    expect(await count('activity WHERE item_id = $1', [doc.id])).toBe(0);
    const purged = await testDb.pool.query<{ before: unknown; item_id: string | null; actor_id: string }>(
      `SELECT before, item_id, actor_id FROM activity WHERE workspace_id = $1 AND operation = 'purge_doc'`,
      [fx.workspaceId],
    );
    expect(purged.rows).toEqual([{ before: { ref: doc.ref }, item_id: null, actor_id: fx.actorId }]);
    const old = await testDb.pool.query<{ before: unknown }>(`SELECT before FROM activity WHERE workspace_id = $1 AND operation IN ('create_doc', 'delete_doc')`, [fx.workspaceId]);
    expect(old.rows.map((row) => row.before)).toEqual([{ ref: doc.ref }, { ref: doc.ref }]);
    const parts = await testDb.pool.query<{ parts: unknown }>('SELECT parts FROM chat_messages WHERE id = $1', [answerId]);
    expect(JSON.stringify(parts.rows)).not.toContain('Secret Title of the doc');
    expect(JSON.stringify(parts.rows)).not.toContain('secret passage');
    expect(await count(`idempotency_keys WHERE workspace_id = $1 AND response::text LIKE '%' || $2 || '%'`, [fx.workspaceId, doc.id])).toBe(0);
    expect(await purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
  });

  it('[core:doc-trash-purge] the stable source stays held by the doc in the trash (source_in_trash) and is free after the purge', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const source = { system: 'obsidian', account: 'Vault', externalId: `notes/${randomUUID()}.md` } as const;
    const imported = (await core.createAgentDoc(grant.ctx, { title: 'Note imported', location: inSpace(), source }, key())).response;
    await core.deleteDoc(fx.ctx, imported.id, key());

    expect(await domainErrorOf(core.createAgentDoc(grant.ctx, { title: 'Once again', location: inSpace(), source }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source'], code: 'source_in_trash' }],
    });

    await core.restoreDocFromTrash(fx.ctx, imported.id, key());
    expect((await core.createAgentDoc(grant.ctx, { title: 'Once again', location: inSpace(), source }, key())).replayed).toBe(true);
    await core.archiveDoc(fx.ctx, imported.id, key());
    expect(await domainErrorOf(core.createAgentDoc(grant.ctx, { title: 'Once again', location: inSpace(), source }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source'], code: 'source_archived' }],
    });
    await core.deleteDoc(fx.ctx, imported.id, key());

    await core.purgeTrashedDoc(fx.ctx, imported.id, key());
    const again = await core.createAgentDoc(grant.ctx, { title: 'Once again', location: inSpace(), source }, key());
    expect(again.replayed).toBe(false);
    expect(again.response.id).not.toBe(imported.id);
  });

  it('[core:doc-trash-purge] deleting for good: only the doc in the trash (the expired one too); out of it, not_in_trash; the repeat returns the stored response and then the doc is not_found', async () => {
    const active = await makeDoc('Active');
    const archived = await makeDoc('Archived');
    await core.archiveDoc(fx.ctx, archived.id, key());
    const trashed = await makeDoc('In Trash');
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const expired = await makeDoc('Expired');
    await core.deleteDoc(fx.ctx, expired.id, key());
    await age(40, expired.id);

    const notInTrash = { kind: 'validation', issues: [{ path: ['doc'], code: 'not_in_trash' }] };
    expect(await domainErrorOf(core.purgeTrashedDoc(fx.ctx, active.id, key()))).toEqual(notInTrash);
    expect(await domainErrorOf(core.purgeTrashedDoc(fx.ctx, archived.id, key()))).toEqual(notInTrash);
    const purgeKey = key();
    const first = await core.purgeTrashedDoc(fx.ctx, trashed.ref, purgeKey);
    expect(first).toEqual({ response: { id: trashed.id, ref: trashed.ref }, replayed: false });
    expect((await core.purgeTrashedDoc(fx.ctx, expired.id, key())).response.ref).toBe(expired.ref);

    expect(await core.purgeTrashedDoc(fx.ctx, trashed.ref, purgeKey)).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(core.purgeTrashedDoc(fx.ctx, trashed.id, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.restoreDocFromTrash(fx.ctx, trashed.id, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await count('items WHERE id = ANY($1::uuid[])', [[trashed.id, expired.id]])).toBe(0);
    expect(await count('items WHERE id = ANY($1::uuid[])', [[active.id, archived.id]])).toBe(2);
  });

  it('[core:doc-trash-purge] the doc that a restore holds is skipped (SKIP LOCKED); the restore that commits while the purge waits for the structure is not erased; repeating finds nothing', async () => {
    const held = await makeDoc('Restored in the middle');
    await core.deleteDoc(fx.ctx, held.id, key());
    await age(31, held.id);
    const restoring = await holdLock(testDb.db, (tx) => tx.execute(sql`UPDATE items SET deleted_at = NULL, deleted_by_actor_id = NULL WHERE id = ${held.id}`));
    expect(await purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
    await restoring.release();
    expect(await count('items WHERE id = $1 AND deleted_at IS NULL', [held.id])).toBe(1);

    const waiting = await makeDoc('Restored before the lock');
    await core.deleteDoc(fx.ctx, waiting.id, key());
    await age(31, waiting.id);
    const structure = await holdLock(testDb.db, async (tx) => {
      await lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId));
      await tx.execute(sql`UPDATE items SET deleted_at = NULL, deleted_by_actor_id = NULL WHERE id = ${waiting.id}`);
    });
    const purging = purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date());
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === 1, { timeoutMs: 10_000, description: 'the purge to wait for the structure' });
    await structure.release();

    expect(await purging).toEqual({ purged: 0 });
    expect(await count('items WHERE id = $1 AND deleted_at IS NULL', [waiting.id])).toBe(1);
    expect(await purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
  });
});

function outcome(settled: PromiseSettledResult<unknown>): string {
  if (settled.status === 'fulfilled') return 'done';
  const error: unknown = settled.reason;
  if (error instanceof DomainFailure) return error.error.kind;
  if (error instanceof PersistenceError) return `sqlstate:${error.code ?? 'none'}`;
  throw error;
}

describe('[core:doc-trash-concurrency] archive, delete and restore against the collab write, append_to_doc and the rename', () => {
  it('[core:doc-trash-concurrency] in each round whoever locks the row first wins: no deadlock, and no write lands on a doc that is archived or in the trash', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    for (let round = 0; round < 6; round += 1) {
      const doc = await makeDoc(`Round ${String(round)}`);
      const binary = new Uint8Array(randomBytes(32));
      const lifecycle = round % 2 === 0 ? core.archiveDoc(fx.ctx, doc.id, key()) : core.deleteDoc(fx.ctx, doc.id, key());
      const [life, stored, appended, renamed] = await Promise.allSettled([
        lifecycle,
        store.store(collabStoreInput({ workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(doc.id), state: binary, projectionMd: 'New text.', appliedOperationIds: [], schemaVersion: 2 })),
        core.appendToDoc(grant.ctx, doc.id, { contentMd: 'From the agent.' }, key()),
        core.renameDoc(fx.ctx, doc.id, { title: `Renamed ${String(round)}` }, key()),
      ]);
      const results = [life, appended, renamed].map(outcome);
      expect(results.filter((result) => result.startsWith('sqlstate'))).toEqual([]);
      expect(results[0]).toBe('done');
      expect(stored.status).toBe('fulfilled');
      const lifeRevision = life.status === 'fulfilled' ? life.value.response.revision : 0;
      const state = await testDb.pool.query<{ ydoc: Buffer | null }>('SELECT ydoc FROM docs WHERE item_id = $1', [doc.id]);
      const storedValue = stored.status === 'fulfilled' ? stored.value : null;
      if (storedValue?.kind === 'stored') {
        expect(storedValue.revision).toBeLessThan(lifeRevision);
        expect(Buffer.from(binary).equals(state.rows[0]?.ydoc ?? Buffer.alloc(0))).toBe(true);
      } else {
        expect(storedValue).toEqual({ kind: 'not_found' });
        expect(state.rows[0]?.ydoc ?? null).toBeNull();
      }
      if (renamed.status === 'fulfilled') expect(renamed.value.response.revision).toBeLessThan(lifeRevision);
      else expect(results[2]).toBe('not_found');
      expect(['done', 'not_found']).toContain(results[1]);
      const after = await store.store(collabStoreInput({ workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(doc.id), state: new Uint8Array(randomBytes(32)), projectionMd: 'Afterwards.', appliedOperationIds: [], schemaVersion: 2 }));
      expect(after).toEqual({ kind: 'not_found' });
    }
  });

  it('[core:doc-trash-concurrency] restoring from the trash and from the archive against the rename and the collab write: no deadlock, and the doc ends readable', async () => {
    for (let round = 0; round < 4; round += 1) {
      const doc = await makeDoc(`Back ${String(round)}`);
      if (round % 2 === 0) await core.deleteDoc(fx.ctx, doc.id, key());
      else await core.archiveDoc(fx.ctx, doc.id, key());
      const restore = round % 2 === 0 ? core.restoreDocFromTrash(fx.ctx, doc.id, key()) : core.restoreDoc(fx.ctx, doc.id, key());
      const settled = await Promise.allSettled([
        restore,
        core.renameDoc(fx.ctx, doc.id, { title: `Round renamed ${String(round)}` }, key()),
        store.store(collabStoreInput({ workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(doc.id), state: new Uint8Array(randomBytes(32)), projectionMd: 'Back.', appliedOperationIds: [], schemaVersion: 2 })),
      ]);
      const results = settled.map(outcome);
      expect(results.filter((result) => result.startsWith('sqlstate'))).toEqual([]);
      expect(results[0]).toBe('done');
      expect(['done', 'not_found']).toContain(results[1]);
      expect((await core.getDoc(fx.ctx, doc.id)).id).toBe(doc.id);
    }
  });
});
