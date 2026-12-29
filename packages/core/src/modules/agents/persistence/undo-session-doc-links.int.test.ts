import { TASK_DOC_LINKS_MAX } from '@physalis/contracts';
import { activity, links } from '@physalis/db';
import { createCoreFixture, endSession, grantAgentSession, openTestDb, taskState, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo doc links workspace');
});

const key = () => randomUUID();
const TRACE = '1af7651916cd43dd8448eb211c80319d';

const newTask = async (title: string) => (await core.createTask(fx.ctx, { listId: fx.listId, title }, key())).response;
const newDoc = async (title: string) => (await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId } }, key())).response;
const personLink = async (taskId: string, docId: string) => (await core.createTaskDocLink(fx.ctx, taskId, { docId }, key())).response;
const storedLinks = async () =>
  (await testDb.db.select({ id: links.id, from: links.fromItemId, to: links.toItemId, kind: links.kind }).from(links).where(and(eq(links.workspaceId, fx.workspaceId), eq(links.category, 'manual')))).map(
    (row) => `${row.from}:${row.kind}:${row.to}`,
  );

async function session(run: (agent: Awaited<ReturnType<typeof grantAgentSession>>['ctx']) => Promise<void>) {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

const preview = (sessionId: string) => core.previewUndoAgentSession(fx.ctx, sessionId);
const undo = async (sessionId: string) => (await core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key())).response;
const rows = (items: readonly { ref: string; effect: string; reason: string }[]) => items.map((item) => `${item.ref} ${item.effect} ${item.reason}`);

describe('[core:undo-session-doc-links] the undo of link_doc and unlink_doc', () => {
  it('[core:undo-session-doc-links] the preview names the doc and the application undoes both writes as the person, compensating the task activity; the second application only counts them', async () => {
    const a = await newTask('A');
    const added = await newDoc('Linked by the session');
    const removed = await newDoc('Unlinked by the session');
    const before = await personLink(a.id, removed.id);

    const sessionId = await session(async (agent) => {
      await core.agentLinkDoc(agent, a.id, { doc: added.ref }, key());
      await core.agentUnlinkDoc(agent, a.id, { linkId: before.id }, key());
    });
    expect(await storedLinks()).toEqual([`${a.id}:related:${added.id}`]);

    const expected = [`${a.ref} restore link_added_by_session`, `${a.ref} restore link_removed_by_session`];
    const seen = await preview(sessionId);
    expect(rows(seen.items)).toEqual(expected);
    expect(seen.items.map((item) => item.detail)).toEqual([
      { kind: 'link', relation: 'related', otherRef: added.ref },
      { kind: 'link', relation: 'related', otherRef: removed.ref },
    ]);
    expect(seen.alreadyUndone).toBe(0);
    expect(seen.docs).toEqual([]);

    const applied = await undo(sessionId);
    expect(rows(applied.items)).toEqual(expected);
    expect(await storedLinks()).toEqual([`${a.id}:related:${removed.id}`]);
    const compensations = await testDb.db
      .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, itemId: activity.itemId, compensated: activity.compensatedActivityId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), isNotNull(activity.compensatedActivityId)));
    expect(compensations.map((row) => [row.operation, row.itemId]).sort()).toEqual([
      ['add_link', a.id],
      ['remove_link', a.id],
    ]);
    expect(compensations.every((row) => row.actorId === fx.actorId && row.sessionId === null)).toBe(true);
    const docHistory = await testDb.db.select({ operation: activity.operation, actorId: activity.actorId }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, added.id)));
    expect(docHistory.map((row) => [row.operation, row.actorId === fx.agentActorId ? 'agent' : 'user'])).toEqual(expect.arrayContaining([['add_link', 'agent'], ['remove_link', 'user']]));
    expect((await core.listTaskDocs(fx.ctx, a.id, {})).items.map((reference) => [reference.item.ref, reference.linkId !== null])).toEqual([[removed.ref, true]]);

    const again = await undo(sessionId);
    expect(again.items).toEqual([]);
    expect(again.alreadyUndone).toBe(2);
    expect(await storedLinks()).toEqual([`${a.id}:related:${removed.id}`]);
  });

  it('[core:undo-session-doc-links] what changed after the session is kept: the link the person already removed is nothing, a link whose doc was archived or whose task went to the "Trash" is a conflict with the reason, and the link that no longer fits the limit is links_limit', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const c = await newTask('C');
    const gone = await newDoc('Doc that vanishes');
    const kept = await newDoc('Doc that stays');
    const full = await newDoc('Doc that fills the limit');
    const ab = await personLink(a.id, gone.id);
    const bk = await personLink(b.id, kept.id);
    const cf = await personLink(c.id, full.id);
    const pairLink = await personLink(a.id, kept.id);

    const sessionId = await session(async (agent) => {
      await core.agentUnlinkDoc(agent, a.id, { linkId: ab.id }, key());
      await core.agentUnlinkDoc(agent, b.id, { linkId: bk.id }, key());
      await core.agentUnlinkDoc(agent, c.id, { linkId: cf.id }, key());
      await core.agentUnlinkDoc(agent, a.id, { linkId: pairLink.id }, key());
    });
    await core.archiveDoc(fx.ctx, gone.id, key());
    await core.deleteTask(fx.ctx, b.id, { expectedRevision: (await taskState(testDb.db, fx.workspaceId, b.id)).revision }, key());
    await testDb.db.execute(sql`
      with seeded as (
        insert into items (workspace_id, type, title, ref, author_actor_id)
        select ${fx.workspaceId}::uuid, 'doc'::item_type, 'SEED' || g, 'SEED-' || g, ${fx.actorId}::uuid from generate_series(1, ${TASK_DOC_LINKS_MAX}) g
        returning id
      )
      insert into links (workspace_id, from_item_id, to_item_id, kind, category, author_actor_id)
      select ${fx.workspaceId}::uuid, ${c.id}::uuid, seeded.id, 'related', 'manual', ${fx.actorId}::uuid from seeded
    `);
    await personLink(a.id, kept.id);

    const applied = await undo(sessionId);

    expect(rows(applied.items)).toEqual([`${a.ref} conflict doc_gone`, `${b.ref} conflict task_gone`, `${c.ref} conflict links_limit`]);
    expect(applied.items.map((item) => item.detail)).toEqual([
      { kind: 'link', relation: 'related', otherRef: null },
      { kind: 'link', relation: 'related', otherRef: kept.ref },
      { kind: 'link', relation: 'related', otherRef: full.ref },
    ]);
    expect(await storedLinks()).not.toContain(`${a.id}:related:${gone.id}`);
    expect(await storedLinks()).not.toContain(`${c.id}:related:${full.id}`);
    expect((await storedLinks()).filter((row) => row === `${a.id}:related:${kept.id}`)).toHaveLength(1);
    expect(rows((await preview(sessionId)).items)).toEqual(rows(applied.items));
  });

  it('[core:undo-session-doc-links] a link the session created stays gone when the person removed it first, and is removed even if the doc was archived after the session (the row is still stored); a doc the session created and the undo archives takes its link with it', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const first = await newDoc('First');
    const second = await newDoc('Second');
    let made = { id: '', ref: '' };
    const sessionId = await session(async (agent) => {
      await core.agentLinkDoc(agent, a.id, { doc: first.ref }, key());
      await core.agentLinkDoc(agent, b.id, { doc: second.ref }, key());
      const created = (await core.createAgentDoc(agent, { title: 'From the session', location: { kind: 'space', id: fx.spaceId }, contentMd: 'Text.' }, key())).response;
      made = { id: created.id, ref: created.ref };
      await core.agentLinkDoc(agent, a.id, { doc: created.ref }, key());
    });
    const firstLink = (await core.listTaskDocs(fx.ctx, a.id, {})).items.find((reference) => reference.item.id === first.id);
    await core.deleteTaskDocLink(fx.ctx, a.id, String(firstLink?.linkId), key());
    await core.archiveDoc(fx.ctx, second.id, key());

    const seen = await preview(sessionId);
    expect(rows(seen.items.filter((item) => item.ref === b.ref))).toEqual([`${b.ref} restore link_added_by_session`]);
    const applied = await undo(sessionId);

    expect(applied.items.filter((item) => item.detail?.kind === 'link').map((item) => item.ref)).toEqual([b.ref]);
    expect(await storedLinks()).toEqual([`${a.id}:related:${made.id}`]);
    expect(await storedLinks()).not.toContain(`${b.id}:related:${second.id}`);
  });

  it('[core:undo-session-doc-links] link_tasks and unlink_tasks in the same session still undo as before, next to the links to docs', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const c = await newTask('C');
    const doc = await newDoc('Doc');
    const ac = (await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: c.id }, key())).response;

    const sessionId = await session(async (agent) => {
      await core.agentLinkTasks(agent, a.id, { otherTaskId: b.id, kind: 'blocks' }, key());
      await core.agentUnlinkTasks(agent, a.id, { linkId: ac.id }, key());
      await core.agentLinkDoc(agent, a.id, { doc: doc.ref }, key());
    });

    const applied = await undo(sessionId);

    expect(rows(applied.items)).toEqual([`${a.ref} restore link_added_by_session`, `${a.ref} restore link_removed_by_session`, `${a.ref} restore link_added_by_session`]);
    expect(applied.items.map((item) => item.detail)).toEqual([
      { kind: 'link', relation: 'blocks', otherRef: b.ref },
      { kind: 'link', relation: 'blocks', otherRef: c.ref },
      { kind: 'link', relation: 'related', otherRef: doc.ref },
    ]);
    expect(await storedLinks()).toEqual([`${a.id}:blocks:${c.id}`]);
  });

  it('[core:undo-session-doc-links] a doc deleted for good after the session is doc_gone with no ref in the preview; two removed links come back together, each counted against the limit of the task', async () => {
    const a = await newTask('A');
    const purged = await newDoc('Doc permanently deleted');
    const first = await newDoc('First that comes back');
    const second = await newDoc('Second that comes back');
    const toPurge = await personLink(a.id, purged.id);
    const l1 = await personLink(a.id, first.id);
    const l2 = await personLink(a.id, second.id);

    const sessionId = await session(async (agent) => {
      await core.agentUnlinkDoc(agent, a.id, { linkId: toPurge.id }, key());
      await core.agentUnlinkDoc(agent, a.id, { linkId: l1.id }, key());
      await core.agentUnlinkDoc(agent, a.id, { linkId: l2.id }, key());
    });
    await core.deleteDoc(fx.ctx, purged.id, key());
    await core.purgeTrashedDoc(fx.ctx, purged.id, key());
    await testDb.db.execute(sql`
      with seeded as (
        insert into items (workspace_id, type, title, ref, author_actor_id)
        select ${fx.workspaceId}::uuid, 'doc'::item_type, 'FILL' || g, 'FILL-' || g, ${fx.actorId}::uuid from generate_series(1, ${TASK_DOC_LINKS_MAX - 1}) g
        returning id
      )
      insert into links (workspace_id, from_item_id, to_item_id, kind, category, author_actor_id)
      select ${fx.workspaceId}::uuid, ${a.id}::uuid, seeded.id, 'related', 'manual', ${fx.actorId}::uuid from seeded
    `);

    const seen = await preview(sessionId);
    expect(seen.items.map((item) => [item.reason, item.effect, item.detail])).toEqual([
      ['doc_gone', 'conflict', { kind: 'link', relation: 'related', otherRef: null }],
      ['link_removed_by_session', 'restore', { kind: 'link', relation: 'related', otherRef: first.ref }],
      ['links_limit', 'conflict', { kind: 'link', relation: 'related', otherRef: second.ref }],
    ]);
    const applied = await undo(sessionId);
    expect(applied.items.map((item) => item.reason)).toEqual(seen.items.map((item) => item.reason));
    const stored = await storedLinks();
    expect(stored).toContain(`${a.id}:related:${first.id}`);
    expect(stored).not.toContain(`${a.id}:related:${second.id}`);
    expect(stored).not.toContain(`${a.id}:related:${purged.id}`);
  });
});
