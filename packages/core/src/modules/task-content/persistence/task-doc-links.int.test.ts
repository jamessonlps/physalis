import { DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX, TASK_LINKS_MAX, ActorId, WorkspaceId } from '@physalis/contracts';
import { activity, links } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createFolder,
  createLink,
  createTaskViaCore,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import { insertTaskDocLink } from './task-doc-links.ts';
import { linkRefusal, lockManualLink } from './task-links.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the links with docs');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

function failureOf(reason: unknown): unknown {
  if (reason instanceof DomainFailure) return reason.error;
  throw reason;
}

const key = () => randomUUID();
const invalid = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });

function task(title = 'Task') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function doc(title = 'Doc', ctx = fx.ctx) {
  return (await core.createDoc(ctx, { title, location: { kind: 'space', id: fx.spaceId } }, key())).response;
}

const linkDoc = (taskId: string, docId: string, idempotencyKey: string = key(), ctx = fx.ctx) => core.createTaskDocLink(ctx, taskId, { docId }, idempotencyKey);
const docsOf = async (taskId: string) => (await core.listTaskDocs(fx.ctx, taskId, {})).items.map((reference) => reference.item.id);
const tasksOfDoc = async (docId: string) => (await core.listDocReferences(fx.ctx, docId, { kind: 'task' })).items.map((reference) => reference.item.id);
const storedLinks = () => testDb.db.select().from(links).where(eq(links.workspaceId, fx.workspaceId)).orderBy(asc(links.createdAt), asc(links.id));
const linkActivity = async (itemId: string) =>
  (await activityOf(testDb.db, fx.workspaceId, itemId)).filter((entry) => entry.operation === 'add_link' || entry.operation === 'remove_link');
const activityCount = async () => (await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))).length;

async function fingerprint() {
  return {
    snapshot: await workspaceSnapshot(testDb.db, fx.workspaceId),
    links: (await storedLinks()).length,
    activity: await activityCount(),
    keys: (await idempotencyEntries(testDb.db, fx.workspaceId)).length,
  };
}

async function seedLinked(itemId: string, kind: 'task' | 'doc', count: number, prefix: string): Promise<void> {
  await testDb.db.execute(sql`
    with seeded as (
      insert into items (workspace_id, type, title, ref, author_actor_id)
      select ${fx.workspaceId}::uuid, ${kind}::item_type, ${prefix} || g, ${prefix} || '-' || g, ${fx.actorId}::uuid
      from generate_series(1, ${count}) g
      returning id
    )
    insert into links (workspace_id, from_item_id, to_item_id, kind, category, author_actor_id)
    select ${fx.workspaceId}::uuid,
      case when ${kind} = 'task' then seeded.id else ${itemId}::uuid end,
      case when ${kind} = 'task' then ${itemId}::uuid else seeded.id end,
      'related', 'manual', ${fx.actorId}::uuid
    from seeded
  `);
}

describe('[core:task-doc-links] linking a task to a doc and unlinking', () => {
  it('[core:task-doc-links] the link is a manual related row from the task to the doc, with add_link on both items and the task revision intact', async () => {
    const a = await task('A');
    const d = await doc('Plan');
    const before = await taskState(testDb.db, fx.workspaceId, a.id);

    const created = await linkDoc(a.id, d.id, 'link-1');

    expect(created.replayed).toBe(false);
    expect(created.response).toEqual({ id: created.response.id, taskId: a.id, doc: { kind: 'doc', id: d.id, ref: d.ref, title: 'Plan', location: { kind: 'space', id: fx.spaceId } } });
    expect(await storedLinks()).toMatchObject([{ id: created.response.id, fromItemId: a.id, toItemId: d.id, kind: 'related', category: 'manual', authorActorId: fx.actorId }]);
    expect((await linkActivity(a.id)).map((entry) => [entry.operation, entry.revision, entry.before, entry.after])).toEqual([
      ['add_link', null, null, { linkId: created.response.id, relation: 'related', otherKind: 'doc', ref: d.ref }],
    ]);
    expect((await linkActivity(d.id)).map((entry) => [entry.operation, entry.revision, entry.after])).toEqual([
      ['add_link', null, { linkId: created.response.id, relation: 'related', otherKind: 'task', ref: a.ref }],
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, a.id)).toEqual(before);
    const history = await core.listTaskActivity(fx.ctx, a.id, {});
    expect(history.items.at(-1)).toMatchObject({ operation: 'add_link', revision: null, detail: { kind: 'link', relation: 'related', otherKind: 'doc', ref: d.ref } });
    expect(await docsOf(a.ref)).toEqual([d.id]);
    expect(await tasksOfDoc(d.ref)).toEqual([a.id]);

    const removed = await core.deleteTaskDocLink(fx.ctx, a.id, created.response.id, 'unlink-1');

    expect(removed).toEqual({ response: { id: created.response.id }, replayed: false });
    expect(await storedLinks()).toEqual([]);
    expect((await linkActivity(a.id)).at(-1)).toMatchObject({ operation: 'remove_link', before: { linkId: created.response.id, relation: 'related', otherKind: 'doc', ref: d.ref }, after: null });
    expect((await linkActivity(d.id)).at(-1)).toMatchObject({ operation: 'remove_link', before: { otherKind: 'task', ref: a.ref } });
    expect(await taskState(testDb.db, fx.workspaceId, a.id)).toEqual(before);
    expect(await docsOf(a.id)).toEqual([]);
  });

  it('[core:task-doc-links] the repeat with the same key is the same response; the same key with another body is an idempotency conflict', async () => {
    const a = await task('A');
    const [d, e] = [await doc('D'), await doc('E')];
    const first = await linkDoc(a.id, d.id, 'same-key');

    const again = await linkDoc(a.id, d.id, 'same-key');
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(linkDoc(a.id, e.id, 'same-key'))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    const removed = await core.deleteTaskDocLink(fx.ctx, a.id, first.response.id, 'remove');
    expect(await core.deleteTaskDocLink(fx.ctx, a.id, first.response.id, 'remove')).toEqual({ response: removed.response, replayed: true });
    expect(await storedLinks()).toEqual([]);
  });

  it('[core:task-doc-links] the agent is forbidden on both writes, before reserving the key and without charging the quota', async () => {
    const a = await task('A');
    const d = await doc('D');
    const created = (await linkDoc(a.id, d.id)).response;
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const before = await fingerprint();

    expect(await domainErrorOf(linkDoc(a.id, d.id, 'agent-1', grant.ctx))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.deleteTaskDocLink(grant.ctx, a.id, created.id, 'agent-2'))).toEqual({ kind: 'forbidden' });

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await fingerprint()).toEqual(before);
    expect((await core.deleteTaskDocLink(fx.ctx, a.id, created.id, 'agent-2')).replayed).toBe(false);
  });

  it('[core:task-doc-links] the refusals write nothing: task_archived, the doc missing, deleted, archived or of another workspace, already_linked and links_limit', async () => {
    const a = await task('A');
    const archivedTask = await task('Archived one');
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedTask.id, expectedRevision: archivedTask.revision }] }, key());
    const [linked, trashed, archived] = [await doc('Linked'), await doc('In Trash'), await doc('Archived')];
    await linkDoc(a.id, linked.id);
    await core.deleteDoc(fx.ctx, trashed.id, key());
    await core.archiveDoc(fx.ctx, archived.id, key());
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = (await core.createDoc(stranger.ctx, { title: 'From outside', location: { kind: 'space', id: stranger.spaceId } }, key())).response;
    const before = await fingerprint();

    expect(await domainErrorOf(linkDoc(archivedTask.id, linked.id))).toEqual(invalid('taskId', 'task_archived'));
    expect(await domainErrorOf(linkDoc(randomUUID(), linked.id))).toEqual({ kind: 'not_found', resource: 'task' });
    for (const missing of [randomUUID(), trashed.id, archived.id, foreign.id, a.id]) {
      expect(await domainErrorOf(linkDoc(a.id, missing)), missing).toEqual({ kind: 'not_found', resource: 'doc' });
    }
    expect(await domainErrorOf(linkDoc(a.id, linked.id))).toEqual(invalid('docId', 'already_linked'));
    expect(await fingerprint()).toEqual(before);
  });

  it('[core:task-doc-links] links_limit in both directions, counting the stored rows; already_linked comes before the limit', async () => {
    const full = await task('Full');
    const [d, other] = [await doc('More one'), await doc('Another')];
    await seedLinked(full.id, 'doc', TASK_DOC_LINKS_MAX - 1, 'DLIM');
    await linkDoc(full.id, other.id);
    const popular = await doc('Popular');
    await seedLinked(popular.id, 'task', DOC_TASK_LINKS_MAX, 'TLIM');
    const free = await task('Free');
    const before = await fingerprint();

    expect(await domainErrorOf(linkDoc(full.id, d.id))).toEqual(invalid('docId', 'links_limit'));
    expect(await domainErrorOf(linkDoc(full.id, other.id))).toEqual(invalid('docId', 'already_linked'));
    expect(await domainErrorOf(linkDoc(free.id, popular.id))).toEqual(invalid('docId', 'links_limit'));
    expect(await fingerprint()).toEqual(before);
  });

  it('[core:task-doc-links] removing the link of another task, a link between tasks or a missing one is not_found link; an archived task is task_archived', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const d = await doc('D');
    const mine = (await linkDoc(a.id, d.id)).response;
    const between = (await core.createTaskLink(fx.ctx, a.id, { relation: 'related', otherTaskId: b.id }, key())).response;
    const before = await fingerprint();

    for (const [taskId, linkId] of [
      [b.id, mine.id],
      [a.id, between.id],
      [a.id, randomUUID()],
    ] as const) {
      expect(await domainErrorOf(core.deleteTaskDocLink(fx.ctx, taskId, linkId, key()))).toEqual({ kind: 'not_found', resource: 'link' });
    }
    expect(await domainErrorOf(core.deleteTaskDocLink(fx.ctx, randomUUID(), mine.id, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await fingerprint()).toEqual(before);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, a.id, mine.id, key()))).toEqual({ kind: 'not_found', resource: 'link' });

    const archived = await task('Going to archive');
    const theirs = (await linkDoc(archived.id, d.id)).response;
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: archived.revision }] }, key());
    expect(await domainErrorOf(core.deleteTaskDocLink(fx.ctx, archived.id, theirs.id, key()))).toEqual(invalid('taskId', 'task_archived'));
    await core.deleteDoc(fx.ctx, d.id, key());
    expect((await core.deleteTaskDocLink(fx.ctx, a.id, mine.id, key())).response).toEqual({ id: mine.id });
    expect((await linkActivity(d.id)).at(-1)).toMatchObject({ operation: 'remove_link', before: { otherKind: 'task', ref: a.ref } });
  });
});

describe('[core:task-doc-links] the doc of the response and the pair already stored', () => {
  it('[core:task-doc-links] the doc comes with its location in a folder or in a list; inserting a stored pair again is already_linked, in either direction', async () => {
    const a = await task('A');
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Folder' });
    const inFolder = (await core.createDoc(fx.ctx, { title: 'In the folder', location: { kind: 'folder', id: folder.id } }, key())).response;
    const inList = (await core.createDoc(fx.ctx, { title: 'In the list', location: { kind: 'list', id: fx.listId } }, key())).response;

    expect((await linkDoc(a.id, inFolder.id)).response.doc.location).toEqual({ kind: 'folder', id: folder.id });
    expect((await linkDoc(a.id, inList.id)).response.doc.location).toEqual({ kind: 'list', id: fx.listId });

    const ctx = { workspaceId: WorkspaceId.parse(fx.workspaceId), actorId: ActorId.parse(fx.actorId) };
    expect(await domainErrorOf(inTransaction(testDb.db, (tx) => insertTaskDocLink(tx, ctx, a.id, inList.id)))).toEqual(invalid('docId', 'already_linked'));
    expect(await domainErrorOf(inTransaction(testDb.db, (tx) => insertTaskDocLink(tx, ctx, inList.id, a.id)))).toEqual(invalid('docId', 'already_linked'));
    expect(await storedLinks()).toHaveLength(2);
  });
});

describe('[core:task-doc-links-concurrent] links at the same time', () => {
  it('[core:task-doc-links-concurrent] twenty links of the same pair: one creates, the others are already_linked, never a database error', async () => {
    const a = await task('A');
    const d = await doc('D');

    const results = await Promise.allSettled(Array.from({ length: 20 }, () => linkDoc(a.id, d.id)));

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const refusals = results.flatMap((result) => (result.status === 'rejected' ? [failureOf(result.reason)] : []));
    expect(refusals).toEqual(Array.from({ length: 19 }, () => invalid('docId', 'already_linked')));
    expect(await storedLinks()).toHaveLength(1);
    expect(await linkActivity(a.id)).toHaveLength(1);
  });

  it('[core:task-doc-links-concurrent] with the task at 99 docs, two links to different docs: one gets in and the other is links_limit', async () => {
    const a = await task('Almost full');
    await seedLinked(a.id, 'doc', TASK_DOC_LINKS_MAX - 1, 'CDOC');
    const [d, e] = [await doc('D'), await doc('E')];

    const results = await Promise.allSettled([linkDoc(a.id, d.id), linkDoc(a.id, e.id)]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.flatMap((result) => (result.status === 'rejected' ? [failureOf(result.reason)] : []))).toEqual([invalid('docId', 'links_limit')]);
    const [count] = await testDb.db
      .select({ total: sql<number>`(count(*))::int` })
      .from(links)
      .where(and(eq(links.workspaceId, fx.workspaceId), eq(links.fromItemId, a.id)));
    expect(count?.total).toBe(TASK_DOC_LINKS_MAX);
  });

  it('[core:task-doc-links-concurrent] with the doc at 999 tasks, two tasks linking it: one gets in and the other is links_limit', async () => {
    const d = await doc('Almost crowded');
    await seedLinked(d.id, 'task', DOC_TASK_LINKS_MAX - 1, 'CTSK');
    const [a, b] = [await task('A'), await task('B')];

    const results = await Promise.allSettled([linkDoc(a.id, d.id), linkDoc(b.id, d.id)]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.flatMap((result) => (result.status === 'rejected' ? [failureOf(result.reason)] : []))).toEqual([invalid('docId', 'links_limit')]);
    const [count] = await testDb.db
      .select({ total: sql<number>`(count(*))::int` })
      .from(links)
      .where(and(eq(links.workspaceId, fx.workspaceId), eq(links.toItemId, d.id)));
    expect(count?.total).toBe(DOC_TASK_LINKS_MAX);
  });
});

describe('[core:task-doc-links-lifecycle] archiving, trashing and purging an end', () => {
  it('[core:task-doc-links-lifecycle] archiving or trashing the doc hides the link from the reads and restoring brings it back', async () => {
    const a = await task('A');
    const d = await doc('D');
    await linkDoc(a.id, d.id);

    await core.archiveDoc(fx.ctx, d.id, key());
    expect(await docsOf(a.id)).toEqual([]);
    await core.restoreDoc(fx.ctx, d.id, key());
    expect(await docsOf(a.id)).toEqual([d.id]);

    await core.deleteDoc(fx.ctx, d.id, key());
    expect(await docsOf(a.id)).toEqual([]);
    expect(await storedLinks()).toHaveLength(1);
    await core.restoreDocFromTrash(fx.ctx, d.id, key());
    expect(await docsOf(a.id)).toEqual([d.id]);
  });

  it('[core:task-doc-links-lifecycle] archiving the task hides it from the doc and restoring brings it back', async () => {
    const a = await task('A');
    const d = await doc('D');
    await linkDoc(a.id, d.id);

    const archived = await core.archiveTasks(fx.ctx, { tasks: [{ taskId: a.id, expectedRevision: a.revision }] }, key());
    expect(archived.response).toBeDefined();
    expect(await tasksOfDoc(d.id)).toEqual([]);
    expect(await domainErrorOf(core.listTaskDocs(fx.ctx, a.id, {}))).toEqual({ kind: 'not_found', resource: 'task' });
    await core.restoreTasks(fx.ctx, { taskIds: [a.id] }, key());
    expect(await tasksOfDoc(d.id)).toEqual([a.id]);
  });

  it('[core:task-doc-links-lifecycle] the purge for good of the doc deletes the row', async () => {
    const a = await task('A');
    const d = await doc('D');
    await linkDoc(a.id, d.id);
    await core.deleteDoc(fx.ctx, d.id, key());

    await core.purgeTrashedDoc(fx.ctx, d.id, key());

    expect(await storedLinks()).toEqual([]);
    expect(await docsOf(a.id)).toEqual([]);
  });
});

describe('[core:task-links-ignore-docs] the links between tasks do not see the ones to docs', () => {
  it('[core:task-links-ignore-docs] a task with 100 docs linked still links and lists tasks', async () => {
    const a = await task('A');
    await seedLinked(a.id, 'doc', TASK_DOC_LINKS_MAX, 'IDOC');
    const b = await task('B');

    const created = await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: b.id }, key());

    expect((await core.listTaskLinks(fx.ctx, a.id)).items).toEqual([created.response]);
    expect(await storedLinks()).toHaveLength(TASK_DOC_LINKS_MAX + 1);
  });

  it('[core:task-links-ignore-docs] a task with 200 links between tasks still links docs; the read, the count and the lock of the links between tasks ignore the doc', async () => {
    const a = await task('A');
    const d = await doc('D');
    const docLink = (await linkDoc(a.id, d.id)).response;
    const others = await Promise.all(Array.from({ length: TASK_LINKS_MAX }, (_, index) => task(`Other ${String(index)}`)));
    for (const other of others) await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: other.id, kind: 'related', category: 'manual', authorActorId: fx.actorId });
    const e = await doc('E');

    expect((await linkDoc(a.id, e.id)).replayed).toBe(false);

    const read = await core.listTaskLinks(fx.ctx, a.id);
    expect(read.items).toHaveLength(TASK_LINKS_MAX);
    expect(read.items.map((item) => item.task.id).sort()).toEqual(others.map((other) => other.id).sort());
    const extra = await task('Extra');
    expect(await inTransaction(testDb.db, (tx) => linkRefusal(tx, WorkspaceId.parse(fx.workspaceId), { kind: 'related', fromItemId: extra.id, toItemId: a.id }))).toBe('links_limit');
    expect(await inTransaction(testDb.db, (tx) => lockManualLink(tx, WorkspaceId.parse(fx.workspaceId), a.id, docLink.id))).toBeUndefined();
    expect((await core.listTaskDocs(fx.ctx, a.id, {})).items.map((reference) => reference.item.id).sort()).toEqual([d.id, e.id].sort());
  });

  it('[core:task-links-ignore-docs] with a doc linked, the count of the links between tasks of the task is still zero', async () => {
    const [a, b] = [await task('A'), await task('B')];
    await linkDoc(a.id, (await doc('D')).id);
    expect(await inTransaction(testDb.db, (tx) => linkRefusal(tx, WorkspaceId.parse(fx.workspaceId), { kind: 'blocks', fromItemId: a.id, toItemId: b.id }))).toBeNull();
    expect((await core.listTaskLinks(fx.ctx, a.id)).items).toEqual([]);
  });
});
