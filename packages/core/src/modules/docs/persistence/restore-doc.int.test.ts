import { DocId, DocLocation, WorkspaceId } from '@physalis/contracts';
import { activity, items } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  domainErrorOf,
  endSession,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openPersonSession,
  openTestDb,
  sessionUsage,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CollabStore } from '../domain/collab.ts';
import type { ApiCore } from '../../../api-core.ts';
import { createCollabStore } from './collab-store.ts';
import { createCore } from '../../../create-core.ts';
import { indexItem } from '../../brain/index.ts';
import { createJobQueue } from '../../../queue/index.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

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
  await testDb.pool.query(`
    CREATE TABLE test_failure_target (workspace_id uuid PRIMARY KEY, stage text NOT NULL);
    CREATE FUNCTION test_fail_restore_doc() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_failure_target WHERE workspace_id = NEW.workspace_id AND stage = TG_ARGV[0]) THEN
        RAISE EXCEPTION 'failure provoked after restoring' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_idempotency BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_fail_restore_doc('idempotency');
  `);
});

afterAll(async () => {
  await store.close();
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of restoring a doc');
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_failure_target');
});

const key = () => randomUUID();
const TRACE = '0af7651916cd43dd8448eb211c80319c';

const where = (kind: 'space' | 'folder' | 'list', id: string) => DocLocation.parse({ kind, id });

async function archivedByUndo(
  title: string,
  location: DocLocation = where('space', fx.spaceId),
  contentMd = 'Agent text.',
  beforeUndo: (created: { id: string; ref: string }) => Promise<void> = () => Promise.resolve(),
) {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const created = (await core.createAgentDoc(grant.ctx, { title, location, contentMd }, key())).response;
  await beforeUndo(created);
  await endSession(core, fx.ctx, grant.sessionId);
  await core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, grant.sessionId, key());
  return created;
}

async function docRow(id: string) {
  const [row] = await testDb.db
    .select({ archivedAt: items.archivedAt, revision: items.revision, updatedAt: items.updatedAt, title: items.title })
    .from(items)
    .where(eq(items.id, id));
  if (row === undefined) throw new Error('doc missing');
  return row;
}

async function projectionOf(id: string): Promise<string> {
  const result = await testDb.pool.query<{ projection_md: string }>('SELECT projection_md FROM docs WHERE item_id = $1', [id]);
  return result.rows[0]?.projection_md ?? '';
}

async function restoreEntries(docId?: string) {
  return testDb.db
    .select({
      itemId: activity.itemId,
      actorId: activity.actorId,
      sessionId: activity.sessionId,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'restore_doc'), docId === undefined ? undefined : eq(activity.itemId, docId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function queued(): Promise<Record<string, number>> {
  const result = await testDb.pool.query<{ key: string; total: number }>(
    `SELECT singleton_key AS key, count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created' GROUP BY singleton_key`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.key, row.total]));
}

async function clearJobs() {
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
}

async function archiveDirectly(id: string) {
  await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, id));
}

const keyRows = async () => (await idempotencyEntries(testDb.db, fx.workspaceId)).length;

describe('[core:restore-doc-comes-back] the doc archived by the undo comes back', () => {
  it('[core:restore-doc-comes-back] comes back to getDoc, listDocs and the hierarchy with the text intact, revision + 1 and a restore_doc activity', async () => {
    const doc = await archivedByUndo('Note from the agent', where('space', fx.spaceId), "Agent's text, which cannot change.");
    const archived = await docRow(doc.id);
    const projection = await projectionOf(doc.id);
    expect(archived.archivedAt).not.toBeNull();
    expect(await domainErrorOf(core.getDoc(fx.ctx, doc.ref))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.listDocs(fx.ctx, {})).items).toEqual([]);
    expect((await core.getHierarchy(fx.ctx)).spaces.flatMap((space) => space.docs)).toEqual([]);

    const { response, replayed } = await core.restoreDoc({ ...fx.ctx, traceId: TRACE }, doc.ref.toLowerCase(), key());

    expect(replayed).toBe(false);
    expect(response).toEqual({ id: doc.id, ref: doc.ref, revision: archived.revision + 1 });
    expect(response.revision).toBeGreaterThanOrEqual(2);
    const restored = await docRow(doc.id);
    expect(restored).toMatchObject({ archivedAt: null, revision: archived.revision + 1, title: 'Note from the agent' });
    expect(restored.updatedAt.getTime()).toBeGreaterThan(archived.updatedAt.getTime() - 1);
    expect(await projectionOf(doc.id)).toBe(projection);
    expect(await core.getDoc(fx.ctx, doc.ref)).toMatchObject({ id: doc.id, contentMd: "Agent's text, which cannot change.", revision: archived.revision + 1 });
    expect((await core.listDocs(fx.ctx, {})).items.map((item) => item.id)).toEqual([doc.id]);
    expect((await core.getHierarchy(fx.ctx)).spaces.flatMap((space) => space.docs.map((node) => node.id))).toEqual([doc.id]);
    expect(await restoreEntries()).toEqual([
      {
        itemId: doc.id,
        actorId: fx.actorId,
        sessionId: null,
        before: { archivedAt: archived.archivedAt?.toISOString() },
        after: { archivedAt: null },
        revision: archived.revision + 1,
        traceId: TRACE,
      },
    ]);
  });

  it('[core:restore-doc-comes-back] by id also works, and archiving again and restoring again works, raising the revision each time', async () => {
    const doc = await archivedByUndo('Two of times');
    const first = await core.restoreDoc(fx.ctx, doc.id, key());
    expect(first.response.revision).toBe(doc.revision + 1);

    await archiveDirectly(doc.id);
    const second = await core.restoreDoc(fx.ctx, doc.ref, key());

    expect(second.response).toEqual({ id: doc.id, ref: doc.ref, revision: doc.revision + 2 });
    expect((await core.getDoc(fx.ctx, doc.id)).revision).toBe(second.response.revision);
    expect(await restoreEntries(doc.id)).toHaveLength(2);
  });

  it('[core:restore-doc-comes-back] the doc of a list and of a folder comes back to the location it left', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inList = await archivedByUndo('In the list', where('list', fx.listId));
    const inFolder = await archivedByUndo('In the folder', where('folder', folder.id));

    await core.restoreDoc(fx.ctx, inList.ref, key());
    await core.restoreDoc(fx.ctx, inFolder.ref, key());

    expect((await core.getDoc(fx.ctx, inList.ref)).location).toEqual({ kind: 'list', id: fx.listId });
    expect((await core.getDoc(fx.ctx, inFolder.ref)).location).toEqual({ kind: 'folder', id: folder.id });
  });
});

describe('[core:restore-doc-refusals] what restoring refuses', () => {
  async function expectUntouched(docId: string, before: Awaited<ReturnType<typeof docRow>>, keysBefore: number) {
    expect(await docRow(docId)).toEqual(before);
    expect(await restoreEntries()).toEqual([]);
    expect(await keyRows()).toBe(keysBefore);
    expect(await queued()).toEqual({});
  }

  it('[core:restore-doc-refusals] a doc that is not archived is validation not_archived at doc, writing nothing and not storing the key', async () => {
    const active = (await core.createDoc(fx.ctx, { title: 'Active', location: where('space', fx.spaceId) }, key())).response;
    await clearJobs();
    const before = await docRow(active.id);
    const keysBefore = await keyRows();

    expect(await domainErrorOf(core.restoreDoc(fx.ctx, active.ref, key()))).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'not_archived' }] });

    await expectUntouched(active.id, before, keysBefore);
  });

  it('[core:restore-doc-refusals] a doc whose space, folder or list is archived is validation location_archived at doc, and nothing changes', async () => {
    const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Space archived', position: 'a1' });
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Another space', position: 'a2' });
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id, folderId: folder.id });
    const inSpace = await archivedByUndo('In the space', where('space', space.id));
    const inFolder = await archivedByUndo('In the folder', where('folder', folder.id));
    const inList = await archivedByUndo('In the list', where('list', list.id));
    await clearJobs();
    const targets = [inSpace, inFolder, inList];
    const before = await Promise.all(targets.map((doc) => docRow(doc.id)));
    const keysBefore = await keyRows();
    const refused = { kind: 'validation', issues: [{ path: ['doc'], code: 'location_archived' }] };

    await testDb.pool.query('UPDATE spaces SET archived_at = now() WHERE id = $1', [space.id]);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, inSpace.ref, key()))).toEqual(refused);
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [folder.id]);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, inFolder.ref, key()))).toEqual(refused);
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [list.id]);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, inList.ref, key()))).toEqual(refused);

    for (const [index, doc] of targets.entries()) expect(await docRow(doc.id)).toEqual(before[index]);
    expect(await restoreEntries()).toEqual([]);
    expect(await keyRows()).toBe(keysBefore);
    expect(await queued()).toEqual({});
  });

  it('[core:restore-doc-refusals] the archived space or folder above also refuses the list doc, and the active container lets it be restored', async () => {
    const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Space above', position: 'a1' });
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id });
    const { list: inFolderList } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id, folderId: folder.id });
    const { list: directList } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id });
    const underFolder = await archivedByUndo('Under the folder', where('list', inFolderList.id));
    const underSpace = await archivedByUndo('Under the space', where('list', directList.id));
    const folderDoc = await archivedByUndo('In the folder of the space', where('folder', folder.id));
    const refused = { kind: 'validation', issues: [{ path: ['doc'], code: 'location_archived' }] };

    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [folder.id]);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, underFolder.ref, key()))).toEqual(refused);
    expect((await core.restoreDoc(fx.ctx, underSpace.ref, key())).response.ref).toBe(underSpace.ref);
    await testDb.pool.query('UPDATE spaces SET archived_at = now() WHERE id = $1', [space.id]);
    await archiveDirectly(underSpace.id);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, underSpace.ref, key()))).toEqual(refused);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, folderDoc.ref, key()))).toEqual(refused);
    expect((await docRow(underFolder.id)).archivedAt).not.toBeNull();
    expect((await docRow(folderDoc.id)).archivedAt).not.toBeNull();
  });

  it('[core:restore-doc-refusals] deleted doc, other-workspace doc and an item that is not a doc are not_found doc; the invalid locator is validation', async () => {
    const deleted = await archivedByUndo('Deleted');
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = (await core.createDoc(other.ctx, { title: 'Outsider', location: where('space', other.spaceId) }, key())).response;
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, foreign.id));
    const task = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task' }, key())).response;
    const notFound = { kind: 'not_found', resource: 'doc' };
    const keysBefore = await keyRows();

    expect(await domainErrorOf(core.restoreDoc(fx.ctx, deleted.ref, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, deleted.id, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, foreign.id, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, task.id, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, 'DOC-9999', key()))).toEqual(notFound);
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, randomUUID(), key()))).toEqual(notFound);
    for (const bad of [task.ref, 'abc', 'DOC-0']) {
      expect(await domainErrorOf(core.restoreDoc(fx.ctx, bad, key())), bad).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });
    }
    expect((await docRow(foreign.id)).archivedAt).not.toBeNull();
    expect(await restoreEntries()).toEqual([]);
    expect(await keyRows()).toBe(keysBefore);
  });

  it('[core:restore-doc-refusals] the agent is forbidden, before reserving the key and without debiting the session quota', async () => {
    const doc = await archivedByUndo('Of the agent');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const before = await docRow(doc.id);
    const keysBefore = await keyRows();
    const idempotencyKey = key();

    expect(await domainErrorOf(core.restoreDoc(grant.ctx, doc.ref, idempotencyKey))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.restoreDoc({ ...fx.ctx, actorId: fx.agentActorId }, doc.ref, key()))).toEqual({ kind: 'forbidden' });

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await docRow(doc.id)).toEqual(before);
    expect(await keyRows()).toBe(keysBefore);
    expect(await restoreEntries()).toEqual([]);
    expect((await core.restoreDoc(fx.ctx, doc.ref, idempotencyKey)).replayed).toBe(false);
  });
});

describe('[core:idempotent-restore-doc] key, repeat and failure in the middle', () => {
  it('[core:idempotent-restore-doc] the repeat returns the stored response with no new activity nor new revision, and the key with another request is conflict', async () => {
    const doc = await archivedByUndo('Repeated');
    const other = await archivedByUndo('Another doc');
    const idempotencyKey = key();

    const first = await core.restoreDoc(fx.ctx, doc.ref, idempotencyKey);
    const again = await core.restoreDoc(fx.ctx, doc.ref, idempotencyKey);
    const otherRequest = await domainErrorOf(core.restoreDoc(fx.ctx, other.ref, idempotencyKey));
    const byId = await domainErrorOf(core.restoreDoc(fx.ctx, doc.id, idempotencyKey));

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(otherRequest).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(byId).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await restoreEntries()).toHaveLength(1);
    expect((await docRow(doc.id)).revision).toBe(first.response.revision);
    expect((await docRow(other.id)).archivedAt).not.toBeNull();
    await archiveDirectly(doc.id);
    expect(await core.restoreDoc(fx.ctx, doc.ref, idempotencyKey)).toEqual({ response: first.response, replayed: true });
    expect((await docRow(doc.id)).archivedAt).not.toBeNull();
  });

  it('[core:idempotent-restore-doc] a failure saving the response undoes the doc, the revision, the activity, the job and the key, without leaking the title, and the same key works afterwards', async () => {
    const doc = await archivedByUndo('Sensitive Title of the doc');
    await clearJobs();
    const before = await docRow(doc.id);
    const keysBefore = await keyRows();
    await testDb.pool.query('INSERT INTO test_failure_target (workspace_id, stage) VALUES ($1, $2)', [fx.workspaceId, 'idempotency']);
    const idempotencyKey = key();

    let error: unknown;
    try {
      await core.restoreDoc(fx.ctx, doc.ref, idempotencyKey);
    } catch (thrown) {
      error = thrown;
    }

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001' });
    expect(String(error)).not.toContain('confidential');
    expect(await docRow(doc.id)).toEqual(before);
    expect(await restoreEntries()).toEqual([]);
    expect(await queued()).toEqual({});
    expect(await keyRows()).toBe(keysBefore);

    await testDb.pool.query('DELETE FROM test_failure_target');
    expect(await core.restoreDoc(fx.ctx, doc.ref, idempotencyKey)).toMatchObject({ replayed: false, response: { revision: before.revision + 1 } });
    expect(await queued()).toEqual({ [doc.id]: 1 });
  });
});

describe('[core:restore-doc-index-and-search] indexing and search', () => {
  it('[core:restore-doc-index-and-search] the doc chunk-embed enters the same transaction, with the versioned payload, and the doc comes back to search', async () => {
    const doc = await archivedByUndo('zirconio manual', where('space', fx.spaceId), 'The unmistakable zirconio describes the procedure.', async (created) => {
      await indexItem(testDb.db, fx.workspaceId, created.id);
      expect((await core.search(fx.ctx, { q: 'zirconio' })).items.map((item) => item.id)).toEqual([created.id]);
    });
    await clearJobs();
    expect((await core.search(fx.ctx, { q: 'zirconio' })).items).toEqual([]);
    expect((await core.search(fx.ctx, { q: doc.ref })).items).toEqual([]);

    await core.restoreDoc(fx.ctx, doc.ref, key());

    expect(await queued()).toEqual({ [doc.id]: 1 });
    const payload = await testDb.pool.query<{ data: unknown }>(`SELECT data FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND singleton_key = $1`, [doc.id]);
    expect(payload.rows[0]?.data).toMatchObject({ version: 1, workspaceId: fx.workspaceId, itemId: doc.id });
    const found = await core.search(fx.ctx, { q: 'zirconio' });
    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({ kind: 'doc', id: doc.id, ref: doc.ref });
    expect((await core.search(fx.ctx, { q: doc.ref })).items[0]).toMatchObject({ kind: 'doc', id: doc.id });
    expect(await indexItem(testDb.db, fx.workspaceId, doc.id)).toMatch(/published|unchanged/);
  });

  it('[core:restore-doc-index-and-search] a refusal enqueues nothing', async () => {
    const active = (await core.createDoc(fx.ctx, { title: 'Active', location: where('space', fx.spaceId) }, key())).response;
    await clearJobs();

    await domainErrorOf(core.restoreDoc(fx.ctx, active.ref, key()));

    expect(await queued()).toEqual({});
  });
});

describe('[core:restore-doc-opens-in-collab] the collab opens the restored doc', () => {
  it('[core:restore-doc-opens-in-collab] authorize refuses the archived doc and accepts it after it is restored, with the new revision in the load', async () => {
    const doc = await archivedByUndo('For the editor', where('space', fx.spaceId), '# Beginning');
    const key_ = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(doc.id) };
    const { token } = await openPersonSession(testDb.db, fx.ctx);
    const authorize = () => store.authorize({ ...key_, sessionToken: token, now: new Date() });
    expect(await authorize()).toBeNull();
    expect(await store.load(key_)).toBeNull();

    const { response } = await core.restoreDoc(fx.ctx, doc.ref, key());

    expect(await authorize()).toEqual({ actorId: fx.actorId, schemaVersion: 1 });
    expect(await store.load(key_)).toEqual({ state: null, projectionMd: '# Beginning', schemaVersion: 1, revision: response.revision, hasVersions: false });
  });
});

describe('[core:restore-doc-source] the stable source of an imported note', () => {
  const SOURCE = { system: 'obsidian', account: 'Vault', externalId: 'Projects/Note.md' } as const;

  it('[core:restore-doc-source] a note imported and undone gives source_archived; restored, repeating the create_doc with the same source returns the same doc, with no new doc', async () => {
    const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = (await core.createAgentDoc(first.ctx, { title: 'Note', location: where('space', fx.spaceId), contentMd: 'Body.', source: SOURCE }, key())).response;
    await endSession(core, fx.ctx, first.sessionId);
    await core.undoAgentSession(fx.ctx, first.sessionId, key());
    const second = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const repeat = () => core.createAgentDoc(second.ctx, { title: 'Note', location: where('space', fx.spaceId), contentMd: 'Body.', source: SOURCE }, key());

    expect(await domainErrorOf(repeat())).toEqual({ kind: 'validation', issues: [{ path: ['source'], code: 'source_archived' }] });

    await core.restoreDoc(fx.ctx, created.ref, key());
    const replay = await repeat();

    expect(replay.replayed).toBe(true);
    expect(replay.response).toMatchObject({ id: created.id, ref: created.ref });
    expect(replay.response.revision).toBe(created.revision + 1);
    const docsOfWorkspace = await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM items WHERE workspace_id = $1 AND type = 'doc'`, [fx.workspaceId]);
    expect(docsOfWorkspace.rows[0]?.total).toBe(1);
  });
});

describe('[core:concurrent-restore-doc] restoring with other writes at the same time', () => {
  it('[core:concurrent-restore-doc] two restores of the same doc with different keys: one wins, the other gets not_archived, and there is a single activity', async () => {
    const doc = await archivedByUndo('Disputed');
    const before = await docRow(doc.id);

    const results = await Promise.all(
      [core.restoreDoc(fx.ctx, doc.ref, key()), core.restoreDoc(fx.ctx, doc.id, key())].map((attempt) => domainErrorOf(attempt).then((error) => ({ error }), () => ({ error: null }))),
    );

    expect(results.map((result) => result.error).filter((error) => error !== null)).toEqual([{ kind: 'validation', issues: [{ path: ['doc'], code: 'not_archived' }] }]);
    expect(await restoreEntries()).toHaveLength(1);
    expect(await docRow(doc.id)).toMatchObject({ archivedAt: null, revision: before.revision + 1 });
  });

  async function containerScenario() {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const listId = (await core.createList(grant.ctx, { spaceId: fx.spaceId, name: 'Contested' }, key())).response.id;
    const doc = (await core.createDoc(fx.ctx, { title: 'In the list, contested', location: where('list', listId) }, key())).response;
    await archiveDirectly(doc.id);
    await endSession(core, fx.ctx, grant.sessionId);
    return { sessionId: grant.sessionId, listId, doc };
  }

  const isListArchived = async (id: string) => (await testDb.pool.query<{ archived: boolean }>('SELECT archived_at IS NOT NULL AS archived FROM lists WHERE id = $1', [id])).rows[0]?.archived;

  async function waitForWaiting(total: number, description: string): Promise<void> {
    await waitFor(
      async () =>
        (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) + (await waitingSessions(testDb.pool, 'advisory')) === total,
      { timeoutMs: 10_000, description },
    );
  }

  it('[core:concurrent-restore-doc] the restore goes in before the undo: the doc comes back and the list is kept, with no visible doc in an archived container', async () => {
    const { sessionId, listId, doc } = await containerScenario();
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select 1 from agent_sessions where id = ${sessionId} for update`));
    const undoing = core.undoAgentSession(fx.ctx, sessionId, key());
    await waitForWaiting(1, 'the undo waiting for the session');

    await core.restoreDoc(fx.ctx, doc.ref, key());
    await held.release();
    const { response } = await undoing;

    expect(response.containers).toEqual([{ kind: 'list', id: listId, name: 'Contested', effect: 'preserve', reason: 'container_not_empty' }]);
    expect(await isListArchived(listId)).toBe(false);
    expect((await core.listDocs(fx.ctx, { listId })).items.map((item) => item.id)).toEqual([doc.id]);
  });

  it('[core:concurrent-restore-doc] the undo goes in first: the list is archived and the restore gets location_archived, with no deadlock', async () => {
    const { sessionId, listId, doc } = await containerScenario();
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select 1 from lists where id = ${listId} for update`));
    const undoing = core.undoAgentSession(fx.ctx, sessionId, key());
    await waitForWaiting(1, 'the undo waiting for the list');
    const restoring = domainErrorOf(core.restoreDoc(fx.ctx, doc.ref, key()));
    await waitForWaiting(2, 'restore waiting for the structural lock');

    await held.release();
    const { response } = await undoing;

    expect(await restoring).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'location_archived' }] });
    expect(response.containers).toEqual([{ kind: 'list', id: listId, name: 'Contested', effect: 'archive', reason: 'created_by_session' }]);
    expect(await isListArchived(listId)).toBe(true);
    expect((await docRow(doc.id)).archivedAt).not.toBeNull();
    expect((await core.listDocs(fx.ctx, {})).items).toEqual([]);
    expect(await restoreEntries()).toEqual([]);
  });
});
