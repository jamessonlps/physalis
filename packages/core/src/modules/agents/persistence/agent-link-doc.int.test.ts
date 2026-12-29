import { DOC_TASK_LINKS_MAX, DocId, DocRef, TASK_DOC_LINKS_MAX, WorkspaceId } from '@physalis/contracts';
import { activity, connections, items, links } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  domainErrorOf,
  endSession,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  taskState,
  workspaceSnapshot,
  type AgentGrant,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import { findDocId } from '../../docs/index.ts';
import { docInAgentReach } from './task-writes.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace for doc links by the agent');
});

const key = () => randomUUID();
const TRACE = '5bf92f3577b34da6a3ce929d0e0e4737';

const open = async (input: Partial<AgentGrantInput> = {}) => {
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
  return grant;
};
const agentCtx = () => ({ ...grant.ctx, traceId: TRACE });
const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;
const newTask = async (title: string, listId: string = fx.listId) => (await core.createTask(fx.ctx, { listId, title }, key())).response;
const newDoc = async (title: string, location: { kind: 'space' | 'folder' | 'list'; id: string } = { kind: 'space', id: fx.spaceId }) =>
  (await core.createDoc(fx.ctx, { title, location }, key())).response;
const archiveTask = async (taskId: string) => core.archiveTasks(fx.ctx, { tasks: [{ taskId, expectedRevision: (await taskState(testDb.db, fx.workspaceId, taskId)).revision }] }, key());
const docRevision = async (docId: string) => (await testDb.db.select({ revision: items.revision }).from(items).where(eq(items.id, docId)))[0]?.revision;
const storedLinks = () => testDb.db.select().from(links).where(and(eq(links.workspaceId, fx.workspaceId), eq(links.category, 'manual'))).orderBy(asc(links.createdAt), asc(links.id));
const activitiesOf = (itemId: string, operations: string[]) =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, traceId: activity.traceId, revision: activity.revision, before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, itemId), inArray(activity.operation, operations)));
const refusal = (code: string, path = 'docId') => ({ kind: 'validation', issues: [expect.objectContaining({ path: [path], code })] });
const notFound = (resource: string) => ({ kind: 'not_found', resource });

async function fingerprint() {
  return {
    snapshot: await workspaceSnapshot(testDb.db, fx.workspaceId),
    links: (await storedLinks()).length,
    activity: (await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))).length,
    used: await used(),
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

describe('[core:agent-link-doc] link_doc and unlink_doc by the agent', () => {
  it('[core:agent-link-doc] links by ref and by id: the row from the task to the doc with the agent as author, add_link on both with the session, one debit each, and no revision changes', async () => {
    await open();
    const task = await newTask('Task');
    const byRef = await newDoc('By ref');
    const byId = await newDoc('By id');
    const taskBefore = (await taskState(testDb.db, fx.workspaceId, task.id)).revision;
    const docBefore = await docRevision(byRef.id);

    const first = await core.agentLinkDoc(agentCtx(), task.id, { doc: byRef.ref }, key());
    const second = await core.agentLinkDoc(agentCtx(), task.id, { doc: byId.id }, key());

    expect(first.replayed).toBe(false);
    expect(first.response).toMatchObject({
      id: task.id,
      ref: task.ref,
      link: { doc: { kind: 'doc', id: byRef.id, ref: byRef.ref, title: 'By ref', location: { kind: 'space', id: fx.spaceId } } },
    });
    expect(second.response.link.doc).toMatchObject({ id: byId.id, ref: byId.ref });
    expect((await storedLinks()).map((row) => [row.id, row.fromItemId, row.toItemId, row.kind, row.authorActorId])).toEqual([
      [first.response.link.id, task.id, byRef.id, 'related', fx.agentActorId],
      [second.response.link.id, task.id, byId.id, 'related', fx.agentActorId],
    ]);
    expect(await activitiesOf(task.id, ['add_link'])).toEqual([
      { operation: 'add_link', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: null, after: { linkId: first.response.link.id, relation: 'related', otherKind: 'doc', ref: byRef.ref } },
      { operation: 'add_link', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: null, after: { linkId: second.response.link.id, relation: 'related', otherKind: 'doc', ref: byId.ref } },
    ]);
    expect(await activitiesOf(byRef.id, ['add_link'])).toEqual([
      { operation: 'add_link', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: null, after: { linkId: first.response.link.id, relation: 'related', otherKind: 'task', ref: task.ref } },
    ]);
    expect(await used()).toBe(2);
    expect((await taskState(testDb.db, fx.workspaceId, task.id)).revision).toBe(taskBefore);
    expect(await docRevision(byRef.id)).toBe(docBefore);
    const seen = await core.listTaskDocs(fx.ctx, task.id, {});
    expect(seen.items.map((reference) => [reference.item.ref, reference.origins, reference.linkId])).toEqual(
      expect.arrayContaining([
        [byRef.ref, ['linked'], first.response.link.id],
        [byId.ref, ['linked'], second.response.link.id],
      ]),
    );
    const { items: writes } = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    const linkWrites = writes.filter((write) => write.operation === 'add_link').map((write) => [write.target.kind, write.target.ref]);
    expect(linkWrites).toEqual(expect.arrayContaining([['doc', byRef.ref], ['doc', byId.ref], ['task', task.ref]]));
  });

  it('[core:agent-link-doc] unlink_doc removes the explicit link by its id, with remove_link on both ends and one debit; the task revision stays; the same link again is not_found link', async () => {
    await open();
    const task = await newTask('Task');
    const doc = await newDoc('Doc');
    const link = (await core.agentLinkDoc(agentCtx(), task.id, { doc: doc.ref }, key())).response.link;

    const removed = await core.agentUnlinkDoc(agentCtx(), task.id, { linkId: link.id }, key());

    expect(removed).toEqual({ response: { id: task.id, ref: task.ref, linkId: link.id }, replayed: false });
    expect(await storedLinks()).toEqual([]);
    expect(await activitiesOf(task.id, ['remove_link'])).toEqual([
      { operation: 'remove_link', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: { linkId: link.id, relation: 'related', otherKind: 'doc', ref: doc.ref }, after: null },
    ]);
    expect(await activitiesOf(doc.id, ['remove_link'])).toHaveLength(1);
    expect(await used()).toBe(2);
    expect((await taskState(testDb.db, fx.workspaceId, task.id)).revision).toBe(1);
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), task.id, { linkId: link.id }, key()))).toEqual(notFound('link'));
  });

  it('[core:agent-link-doc] the refusals write nothing and debit nothing: task archived, doc archived, doc deleted, nonexistent doc, already linked and the limit of each side', async () => {
    await open();
    const task = await newTask('Task');
    const archivedTask = await newTask('Archived one');
    const doc = await newDoc('Doc');
    const archivedDoc = await newDoc('Doc archived');
    const deletedDoc = await newDoc('Deleted doc');
    await archiveTask(archivedTask.id);
    await core.archiveDoc(fx.ctx, archivedDoc.id, key());
    await core.deleteDoc(fx.ctx, deletedDoc.id, key());
    await core.agentLinkDoc(agentCtx(), task.id, { doc: doc.ref }, key());
    const before = await fingerprint();

    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), archivedTask.id, { doc: doc.ref }, key()))).toEqual(refusal('task_archived', 'taskId'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: archivedDoc.ref }, key()))).toEqual(notFound('doc'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: deletedDoc.id }, key()))).toEqual(notFound('doc'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: 'DOC-9999' }, key()))).toEqual(notFound('doc'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), randomUUID(), { doc: doc.ref }, key()))).toEqual(notFound('task'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: doc.id }, key()))).toEqual(refusal('already_linked'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: 'TASK-1' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await fingerprint()).toEqual(before);

    const crowdedTask = await newTask('With many docs');
    await seedLinked(crowdedTask.id, 'doc', TASK_DOC_LINKS_MAX, 'DOCSEED');
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), crowdedTask.id, { doc: doc.ref }, key()))).toEqual(refusal('links_limit'));
    const crowdedDoc = await newDoc('With many tasks');
    await seedLinked(crowdedDoc.id, 'task', DOC_TASK_LINKS_MAX, 'TASKSEED');
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: crowdedDoc.ref }, key()))).toEqual(refusal('links_limit'));
    expect(await used()).toBe(before.used);
  });

  it('[core:agent-link-doc] the same key repeated returns the stored response with no new debit or activity; the same key with another request is conflict idempotency; the id in place of the ref is another request', async () => {
    await open();
    const task = await newTask('Task');
    const doc = await newDoc('Doc');
    const other = await newDoc('Another');
    const idempotencyKey = key();

    const first = await core.agentLinkDoc(agentCtx(), task.id, { doc: doc.ref }, idempotencyKey);
    const replay = await core.agentLinkDoc(agentCtx(), task.id, { doc: doc.ref }, idempotencyKey);

    expect(replay).toEqual({ response: first.response, replayed: true });
    expect(await used()).toBe(1);
    expect(await storedLinks()).toHaveLength(1);
    expect(await activitiesOf(task.id, ['add_link'])).toHaveLength(1);
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: other.ref }, idempotencyKey))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: doc.id }, idempotencyKey))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await used()).toBe(1);

    const unlinkKey = key();
    const removed = await core.agentUnlinkDoc(agentCtx(), task.id, { linkId: first.response.link.id }, unlinkKey);
    expect(await core.agentUnlinkDoc(agentCtx(), task.id, { linkId: first.response.link.id }, unlinkKey)).toEqual({ response: removed.response, replayed: true });
    expect(await used()).toBe(2);
  });

  it('[core:agent-link-doc] the link made with the id and the one made with the ref are the same: after one, the other is already_linked; the doc in a folder and in a list shows its location', async () => {
    await open();
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const task = await newTask('Task');
    const inFolder = await newDoc('In the folder', { kind: 'folder', id: folder.id });
    const inList = await newDoc('In the list', { kind: 'list', id: fx.listId });

    const linked = await core.agentLinkDoc(agentCtx(), task.id, { doc: inFolder.id }, key());
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: inFolder.ref }, key()))).toEqual(refusal('already_linked'));
    const second = await core.agentLinkDoc(agentCtx(), task.id, { doc: inList.ref }, key());

    expect(linked.response.link.doc.location).toEqual({ kind: 'folder', id: folder.id });
    expect(second.response.link.doc.location).toEqual({ kind: 'list', id: fx.listId });
  });
});

describe('[core:agent-link-doc-scope] link_doc and unlink_doc: connection, places and who writes', () => {
  it('[core:agent-link-doc-scope] with the connection revoked or without tasks:write it refuses with no effect; a closed period does not refuse', async () => {
    const task = await newTask('Task');
    const doc = await newDoc('Doc');
    const other = await newDoc('Another');
    await open({ scopes: ['docs:write'] });
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: doc.ref }, key()))).toEqual({ kind: 'forbidden', scope: 'tasks:write' });
    expect(await storedLinks()).toEqual([]);

    await open();
    const link = (await core.agentLinkDoc(agentCtx(), task.id, { doc: doc.ref }, key())).response.link;
    await endSession(core, fx.ctx, grant.sessionId);
    await core.agentLinkDoc(agentCtx(), task.id, { doc: other.ref }, key());
    expect(await storedLinks()).toHaveLength(2);

    await testDb.db.update(connections).set({ revokedAt: new Date() }).where(eq(connections.id, grant.tokenId));
    const before = await fingerprint();
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), task.id, { linkId: link.id }, key()))).toEqual({ kind: 'forbidden' });
    expect(await fingerprint()).toEqual(before);
  });

  it('[core:agent-link-doc-scope] a task outside the places is not_found task; a doc outside the places is not_found doc, with no write', async () => {
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id })).list.id;
    const task = await newTask('Task');
    const farTask = await newTask('Far', otherList);
    const inside = await newDoc('Inside');
    const outside = await newDoc('Outside', { kind: 'space', id: otherSpace.id });

    await open({ root: { kind: 'space', id: fx.spaceId } });
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), farTask.id, { doc: inside.ref }, key()))).toEqual(notFound('task'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: outside.ref }, key()))).toEqual(notFound('doc'));
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: outside.id }, key()))).toEqual(notFound('doc'));
    expect(await used()).toBe(0);
    await endSession(core, fx.ctx, grant.sessionId);

    await open({ places: [{ kind: 'list', id: fx.listId }] });
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: inside.ref }, key()))).toEqual(notFound('doc'));
    const inList = await newDoc('In the list of the session', { kind: 'list', id: fx.listId });
    const ok = await core.agentLinkDoc(agentCtx(), task.id, { doc: inList.ref }, key());
    expect(ok.response.link.doc.ref).toBe(inList.ref);
    expect(await used()).toBe(1);
    await core.createTaskDocLink(fx.ctx, task.id, { docId: inside.id }, key());
    const outsideLink = (await storedLinks()).find((row) => row.toItemId === inside.id);
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), task.id, { linkId: String(outsideLink?.id) }, key()))).toEqual(notFound('link'));
    expect(await used()).toBe(1);
  });

  it('[core:agent-link-doc-scope] a task in a "Local only" space is forbidden; outside the places, not_found task; a doc in a "Local only" space is not_found doc', async () => {
    const localSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const localList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: localSpace.id })).list.id;
    const task = await newTask('Task');
    const hiddenTask = await newTask('Local only', localList);
    const doc = await newDoc('Doc');
    const hiddenDoc = await newDoc('Doc local only', { kind: 'space', id: localSpace.id });
    await core.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());

    await open();
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), hiddenTask.id, { doc: doc.ref }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), task.id, { doc: hiddenDoc.ref }, key()))).toEqual(notFound('doc'));
    expect(await used()).toBe(0);
    await endSession(core, fx.ctx, grant.sessionId);

    const outsideList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const outsideTask = await newTask('Outside the session', outsideList);
    await open({ places: [{ kind: 'list', id: fx.listId }] });
    const inList = await newDoc('In the list', { kind: 'list', id: fx.listId });
    expect(await domainErrorOf(core.agentLinkDoc(agentCtx(), outsideTask.id, { doc: inList.ref }, key()))).toEqual(notFound('task'));
    expect(await used()).toBe(0);
    expect(await storedLinks()).toEqual([]);
  });

  it('[core:agent-link-doc-scope] the unlink of a link whose task is in a "Local only" space is forbidden; a link of another task, a link between tasks and a mention are not_found link; the person cannot write by these functions', async () => {
    const task = await newTask('Task');
    const other = await newTask('Other');
    const doc = await newDoc('Doc');
    const link = (await core.createTaskDocLink(fx.ctx, task.id, { docId: doc.id }, key())).response;
    const between = (await core.createTaskLink(fx.ctx, task.id, { relation: 'related', otherTaskId: other.id }, key())).response;
    const [mention] = await testDb.db
      .insert(links)
      .values({ workspaceId: fx.workspaceId, fromItemId: task.id, toItemId: doc.id, kind: 'mentions', category: 'extracted', transformVersion: '1', traceId: TRACE, sourceRevision: 1 })
      .returning({ id: links.id });

    await open();
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), other.id, { linkId: link.id }, key()))).toEqual(notFound('link'));
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), task.id, { linkId: between.id }, key()))).toEqual(notFound('link'));
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), task.id, { linkId: String(mention?.id) }, key()))).toEqual(notFound('link'));
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), task.id, { linkId: link.id }, key()))).toEqual(notFound('link'));
    expect(await storedLinks()).toHaveLength(2);
    expect(await used()).toBe(0);

    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    expect(await domainErrorOf(core.agentUnlinkDoc(agentCtx(), task.id, { linkId: link.id }, key()))).toEqual({ kind: 'forbidden' });
    expect(await used()).toBe(0);

    const keys = (await idempotencyEntries(testDb.db, fx.workspaceId)).length;
    expect(await domainErrorOf(core.agentLinkDoc(fx.ctx, task.id, { doc: doc.ref }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentUnlinkDoc(fx.ctx, task.id, { linkId: link.id }, key()))).toEqual({ kind: 'forbidden' });
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).length).toBe(keys);
  });

  it('[core:agent-link-doc-scope] link_tasks, with the link to a doc around, still links tasks and counts only the links between tasks', async () => {
    await open();
    const a = await newTask('A');
    const b = await newTask('B');
    const doc = await newDoc('Doc');
    await core.agentLinkDoc(agentCtx(), a.id, { doc: doc.ref }, key());
    const link = await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: b.id, kind: 'related' }, key());
    expect(link.response.link.task.id).toBe(b.id);
    expect((await core.listTaskLinks(fx.ctx, a.id)).items.map((item) => item.task.id)).toEqual([b.id]);
  });
});

describe('[core:agent-link-doc-scope] the reach of a doc and the doc lookup', () => {
  it('[core:agent-link-doc-scope] the person reaches every doc; a doc that does not exist is out of reach for a scope; findDocId finds by id and by ref, archived and trashed included, and refuses what does not exist', async () => {
    const doc = await newDoc('Doc within reach');
    const archived = await newDoc('Doc archived within reach');
    await core.archiveDoc(fx.ctx, archived.id, key());
    await open({ places: [{ kind: 'list', id: fx.listId }] });
    const workspaceId = WorkspaceId.parse(fx.workspaceId);
    await inTransaction(testDb.db, async (tx) => {
      expect(await docInAgentReach(tx, workspaceId, null, randomUUID())).toBe(true);
      expect(await findDocId(tx, workspaceId, { by: 'ref', ref: doc.ref })).toBe(doc.id);
      expect(await findDocId(tx, workspaceId, { by: 'id', id: DocId.parse(archived.id) })).toBe(archived.id);
    });
    const lookup = (locator: Parameters<typeof findDocId>[2]) => inTransaction(testDb.db, (tx) => findDocId(tx, workspaceId, locator));
    expect(await domainErrorOf(lookup({ by: 'ref', ref: DocRef.parse('DOC-9999') }))).toEqual(notFound('doc'));
    expect(await domainErrorOf(lookup({ by: 'id', id: DocId.parse(randomUUID()) }))).toEqual(notFound('doc'));
  });
});
