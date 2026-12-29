import { DocLocation } from '@physalis/contracts';
import { activity, docs, folders, idempotencyKeys, items, lists, spaces } from '@physalis/db';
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

const TRACE = '1af7651916cd43dd8448eb211c80319c';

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
  fx = await createCoreFixture(testDb.db, 'Undo renames workspace');
});

type AgentCtx = AgentGrant['ctx'];
const key = () => randomUUID();

async function agentSession(run: (agent: AgentCtx) => Promise<void>): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

const asAgent = (agent: AgentCtx) => ({ ...agent, traceId: TRACE });
const undo = (sessionId: string, idempotencyKey: string = key()) => core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, idempotencyKey);

async function world() {
  const space = (await core.createSpace(fx.ctx, { name: 'Home' }, key())).response.id;
  const folder = (await core.createFolder(fx.ctx, { spaceId: space, name: 'Construction' }, key())).response.id;
  const list = (await core.createList(fx.ctx, { spaceId: space, folderId: folder, name: 'Shopping' }, key())).response.id;
  const doc = (await core.createDoc(fx.ctx, { title: 'Minutes', location: DocLocation.parse({ kind: 'list', id: list }), contentMd: "The person's text." }, key())).response;
  return { space, folder, list, doc };
}
type World = Awaited<ReturnType<typeof world>>;

const nameOf = async (table: typeof spaces | typeof folders | typeof lists, id: string) => (await testDb.db.select({ name: table.name }).from(table).where(eq(table.id, id)))[0]?.name;
const docRow = async (id: string) =>
  (await testDb.db.select({ title: items.title, revision: items.revision, archivedAt: items.archivedAt, projectionMd: docs.projectionMd }).from(items).innerJoin(docs, eq(docs.itemId, items.id)).where(eq(items.id, id)))[0];
const undoEntries = () =>
  testDb.db
    .select({ itemId: activity.itemId, actorId: activity.actorId, sessionId: activity.sessionId, before: activity.before, after: activity.after, revision: activity.revision, traceId: activity.traceId, compensatedActivityId: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session')))
    .orderBy(asc(activity.createdAt), asc(activity.id));
async function renameActivityId(sessionId: string, operation: string, last = true): Promise<string> {
  const rows = await testDb.db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.sessionId, sessionId), eq(activity.operation, operation)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
  const found = last ? rows.at(-1) : rows[0];
  if (found === undefined) throw new Error(`session ${operation} missing`);
  return found.id;
}

async function renameAll(agent: AgentCtx, w: World): Promise<void> {
  await core.agentRenameSpace(asAgent(agent), w.space, { name: 'New home' }, key());
  await core.agentRenameFolder(asAgent(agent), w.folder, { name: 'Renovations' }, key());
  await core.agentRenameList(asAgent(agent), w.list, { name: 'Material' }, key());
  await core.agentRenameDoc(asAgent(agent), w.doc.id, { title: 'Renovation minutes' }, key());
}

describe('[core:undo-session-rename] the session\'s renames', () => {
  it('[core:undo-session-rename] the preview shows each rename with the name from before and the current one; the application gives the names back and the response is the preview', async () => {
    const w = await world();
    const sessionId = await agentSession((agent) => renameAll(agent, w));

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    const row = (kind: string, id: string, ref: string | null, from: string, to: string) => ({
      kind,
      id,
      ref,
      effect: 'restore',
      reason: 'renamed_by_session',
      detail: { kind: 'rename', from, to },
    });
    expect(preview.renames).toEqual([
      row('space', w.space, null, 'Home', 'New home'),
      row('folder', w.folder, null, 'Construction', 'Renovations'),
      row('list', w.list, null, 'Shopping', 'Material'),
      row('doc', w.doc.id, w.doc.ref, 'Minutes', 'Renovation minutes'),
    ]);
    expect(preview).toMatchObject({ alreadyUndone: 0, items: [], docs: [], containers: [] });
    expect(await nameOf(spaces, w.space)).toBe('New home');

    const { response, replayed } = await undo(sessionId);

    expect(replayed).toBe(false);
    expect(response.renames).toEqual(preview.renames);
    expect([await nameOf(spaces, w.space), await nameOf(folders, w.folder), await nameOf(lists, w.list)]).toEqual(['Home', 'Construction', 'Shopping']);
    expect(await docRow(w.doc.id)).toMatchObject({ title: 'Minutes', revision: 3, projectionMd: "The person's text.", archivedAt: null });
    const entries = await undoEntries();
    const base = { actorId: fx.actorId, sessionId: null, traceId: TRACE };
    expect(entries).toEqual([
      { ...base, itemId: null, revision: null, before: { kind: 'space', id: w.space, name: 'New home' }, after: { kind: 'space', id: w.space, name: 'Home' }, compensatedActivityId: await renameActivityId(sessionId, 'rename_space') },
      { ...base, itemId: null, revision: null, before: { kind: 'folder', id: w.folder, name: 'Renovations' }, after: { kind: 'folder', id: w.folder, name: 'Construction' }, compensatedActivityId: await renameActivityId(sessionId, 'rename_folder') },
      { ...base, itemId: null, revision: null, before: { kind: 'list', id: w.list, name: 'Material' }, after: { kind: 'list', id: w.list, name: 'Shopping' }, compensatedActivityId: await renameActivityId(sessionId, 'rename_list') },
      { ...base, itemId: w.doc.id, revision: 3, before: { title: 'Renovation minutes' }, after: { title: 'Minutes' }, compensatedActivityId: await renameActivityId(sessionId, 'rename_doc') },
    ]);
  });

  it('[core:undo-session-rename] renamed more than once, the name goes back to the one from before the first rename; renamed back to the original (A to B to A), there is nothing to undo', async () => {
    const w = await world();
    const sessionId = await agentSession(async (agent) => {
      await core.agentRenameSpace(asAgent(agent), w.space, { name: 'Home B' }, key());
      await core.agentRenameSpace(asAgent(agent), w.space, { name: 'Home C' }, key());
      await core.agentRenameList(asAgent(agent), w.list, { name: 'Other' }, key());
      await core.agentRenameList(asAgent(agent), w.list, { name: 'Shopping' }, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.renames).toEqual([{ kind: 'space', id: w.space, ref: null, effect: 'restore', reason: 'renamed_by_session', detail: { kind: 'rename', from: 'Home', to: 'Home C' } }]);
    await undo(sessionId);
    expect(await nameOf(spaces, w.space)).toBe('Home');
    expect(await nameOf(lists, w.list)).toBe('Shopping');
    expect((await undoEntries()).map((entry) => entry.compensatedActivityId)).toEqual([await renameActivityId(sessionId, 'rename_space')]);
  });

  it('[core:undo-session-rename] what the person renamed afterwards stays as it is (preserve, with the reason and the names), and the rest of the session still goes back', async () => {
    const w = await world();
    const sessionId = await agentSession((agent) => renameAll(agent, w));
    await core.renameFolder(fx.ctx, w.folder, { name: 'By the person' }, key());
    await core.renameDoc(fx.ctx, w.doc.id, { title: 'Title of the person' }, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.renames.map((row) => [row.kind, row.effect, row.reason, row.detail])).toEqual([
      ['space', 'restore', 'renamed_by_session', { kind: 'rename', from: 'Home', to: 'New home' }],
      ['folder', 'preserve', 'changed_after_session', { kind: 'rename', from: 'Construction', to: 'By the person' }],
      ['list', 'restore', 'renamed_by_session', { kind: 'rename', from: 'Shopping', to: 'Material' }],
      ['doc', 'preserve', 'changed_after_session', { kind: 'rename', from: 'Minutes', to: 'Title of the person' }],
    ]);

    const { response } = await undo(sessionId);

    expect(response.renames).toEqual(preview.renames);
    expect([await nameOf(spaces, w.space), await nameOf(folders, w.folder), await nameOf(lists, w.list)]).toEqual(['Home', 'By the person', 'Shopping']);
    expect((await docRow(w.doc.id))?.title).toBe('Title of the person');
    expect((await undoEntries()).map((entry) => entry.before)).toEqual([
      { kind: 'space', id: w.space, name: 'New home' },
      { kind: 'list', id: w.list, name: 'Material' },
    ]);
  });

  it('[core:undo-session-rename] repeating with the same key returns the stored response; with another key nothing is left, the renames count as already undone and nothing is written again', async () => {
    const w = await world();
    const sessionId = await agentSession((agent) => renameAll(agent, w));
    const idempotencyKey = key();

    const first = await undo(sessionId, idempotencyKey);
    const same = await undo(sessionId, idempotencyKey);
    const other = await undo(sessionId);
    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(first.response.renames).toHaveLength(4);
    expect(same).toEqual({ response: first.response, replayed: true });
    expect(other.response.renames).toEqual([]);
    expect(other.response.alreadyUndone).toBe(4);
    expect(preview).toEqual(other.response);
    expect(await undoEntries()).toHaveLength(4);
    expect((await docRow(w.doc.id))?.revision).toBe(3);
  });

  it('[core:undo-session-rename] a target archived afterwards is nothing to undo; a person rename that happened before the session does not count', async () => {
    const w = await world();
    await core.renameSpace(fx.ctx, w.space, { name: 'Home of the person' }, key());
    const sessionId = await agentSession((agent) => renameAll(agent, w));
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, w.list));
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, w.doc.id));

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.renames.map((row) => row.kind)).toEqual(['space', 'folder']);
    expect(preview.renames[0]?.detail).toEqual({ kind: 'rename', from: 'Home of the person', to: 'New home' });
    await undo(sessionId);
    expect(await nameOf(spaces, w.space)).toBe('Home of the person');
    expect(await nameOf(lists, w.list)).toBe('Material');
    expect((await docRow(w.doc.id))?.title).toBe('Renovation minutes');
  });

  it('[core:undo-session-rename] a container and a doc the session created and renamed follow the creation row: archived (with the doc text) and no rename row; the container with something that stays is kept with its current name', async () => {
    const w = await world();
    const created = { space: '', list: '', keptList: '', doc: '' };
    const sessionId = await agentSession(async (agent) => {
      created.space = (await core.createSpace(asAgent(agent), { name: 'Of the agent' }, key())).response.id;
      created.list = (await core.createList(asAgent(agent), { spaceId: created.space, name: 'Agent list' }, key())).response.id;
      created.doc = (await core.createAgentDoc(asAgent(agent), { title: "The agent's doc", location: DocLocation.parse({ kind: 'list', id: created.list }), contentMd: 'Agent text.' }, key())).response.id;
      created.keptList = (await core.createList(asAgent(agent), { spaceId: w.space, name: "List in the person's space" }, key())).response.id;
      await core.agentRenameSpace(asAgent(agent), created.space, { name: 'Of the agent 2' }, key());
      await core.agentRenameList(asAgent(agent), created.list, { name: 'Agent list 2' }, key());
      await core.agentRenameDoc(asAgent(agent), created.doc, { title: "The agent's doc 2" }, key());
      await core.agentRenameList(asAgent(agent), created.keptList, { name: 'List renamed' }, key());
      await core.createTask(fx.ctx, { listId: created.keptList, title: 'Task of the person' }, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.renames).toEqual([]);
    expect(preview.containers.map((container) => [container.kind, container.name, container.effect, container.reason])).toEqual([
      ['list', 'Agent list 2', 'archive', 'created_by_session'],
      ['list', 'List renamed', 'preserve', 'container_not_empty'],
      ['space', 'Of the agent 2', 'archive', 'created_by_session'],
    ]);
    expect(preview.docs.map((doc) => [doc.title, doc.effect])).toEqual([["The agent's doc 2", 'archive']]);

    await undo(sessionId);

    expect(await nameOf(lists, created.keptList)).toBe('List renamed');
    expect(await nameOf(spaces, created.space)).toBe('Of the agent 2');
    expect((await docRow(created.doc))?.archivedAt).not.toBeNull();
  });

  it('[core:undo-session-rename] the person\'s own renames (no session) do not enter the undo: only the agent\'s activities count', async () => {
    const w = await world();
    const sessionId = await agentSession(async (agent) => {
      await core.agentRenameFolder(asAgent(agent), w.folder, { name: 'By the agent' }, key());
    });
    await core.renameList(fx.ctx, w.list, { name: 'By the person, no session' }, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.renames.map((row) => row.kind)).toEqual(['folder']);
    await undo(sessionId);
    expect(await nameOf(lists, w.list)).toBe('By the person, no session');
    expect(await nameOf(folders, w.folder)).toBe('Construction');
  });

  it('[core:undo-session-rename] a response stored before this change (no renames, no detail in the items) is still read when the same key is repeated, with the defaults', async () => {
    const w = await world();
    const sessionId = await agentSession(async (agent) => {
      await core.createTask(asAgent(agent), { listId: fx.listId, title: 'Created before' }, key());
      await core.agentRenameList(asAgent(agent), w.list, { name: 'Material' }, key());
    });
    const idempotencyKey = key();
    const first = await undo(sessionId, idempotencyKey);
    expect(first.response.items).toHaveLength(1);
    expect(first.response.renames).toHaveLength(1);
    const withoutRenames = {
      sessionId: first.response.sessionId,
      items: first.response.items.map((item) => ({ itemId: item.itemId, ref: item.ref, title: item.title, effect: item.effect, reason: item.reason })),
      comments: first.response.comments,
      docs: first.response.docs,
      containers: first.response.containers,
      alreadyUndone: first.response.alreadyUndone,
    };
    await testDb.db
      .update(idempotencyKeys)
      .set({ response: withoutRenames })
      .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.key, idempotencyKey)));

    const again = await undo(sessionId, idempotencyKey);

    expect(again.replayed).toBe(true);
    expect(again.response).toEqual({ ...first.response, renames: [], moves: [], items: first.response.items.map((item) => ({ ...item, detail: null })) });
  });
});
