import { DocLocation } from '@physalis/contracts';
import { activity, docs, folders, items, lists, spaces } from '@physalis/db';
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
  fx = await createCoreFixture(testDb.db, 'Workspace for renames from the agent');
});

const key = () => randomUUID();
const TRACE = '5bf92f3577b34da6a3ce929d0e0e4736';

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
  const doc = (await core.createDoc(fx.ctx, { title: 'Minutes', location: DocLocation.parse({ kind: 'list', id: list }), contentMd: "The person's text." }, key())).response;
  return { space, folder, list, doc };
}

const renameActivities = () =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, traceId: activity.traceId, itemId: activity.itemId, revision: activity.revision, before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.operation, ['rename_space', 'rename_folder', 'rename_list', 'rename_doc']), eq(activity.actorId, fx.agentActorId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
const nameOf = async (table: typeof spaces | typeof folders | typeof lists, id: string) => (await testDb.db.select({ name: table.name }).from(table).where(eq(table.id, id)))[0]?.name;
const docRow = async (id: string) =>
  (await testDb.db.select({ title: items.title, revision: items.revision, archivedAt: items.archivedAt, projectionMd: docs.projectionMd }).from(items).innerJoin(docs, eq(docs.itemId, items.id)).where(eq(items.id, id)))[0];

describe('[core:agent-rename] the four renames by the agent', () => {
  it('[core:agent-rename] renames a space, a folder, a list and a doc, with the activity of the agent (period and trace), the write counted and the doc text and revision rules', async () => {
    const w = await world();
    await open();

    const space = await core.agentRenameSpace(agentCtx(), w.space, { name: '  New home ' }, key());
    const folder = await core.agentRenameFolder(agentCtx(), w.folder, { name: 'Renovations' }, key());
    const list = await core.agentRenameList(agentCtx(), w.list, { name: 'Material' }, key());
    const doc = await core.agentRenameDoc(agentCtx(), w.doc.ref, { title: 'Renovation minutes' }, key());

    expect(space).toEqual({ replayed: false, response: { id: w.space, name: 'New home' } });
    expect(folder.response).toEqual({ id: w.folder, spaceId: w.space, name: 'Renovations' });
    expect(list.response).toEqual({ id: w.list, spaceId: w.space, folderId: w.folder, name: 'Material' });
    expect(doc.response).toEqual({ id: w.doc.id, ref: w.doc.ref, title: 'Renovation minutes', revision: 2 });
    expect([await nameOf(spaces, w.space), await nameOf(folders, w.folder), await nameOf(lists, w.list)]).toEqual(['New home', 'Renovations', 'Material']);
    expect(await docRow(w.doc.id)).toMatchObject({ title: 'Renovation minutes', revision: 2, projectionMd: "The person's text." });
    const base = { actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null };
    expect(await renameActivities()).toEqual([
      { ...base, operation: 'rename_space', itemId: null, before: { id: w.space, name: 'Home' }, after: { id: w.space, name: 'New home' } },
      { ...base, operation: 'rename_folder', itemId: null, before: { id: w.folder, name: 'Construction' }, after: { id: w.folder, name: 'Renovations' } },
      { ...base, operation: 'rename_list', itemId: null, before: { id: w.list, name: 'Shopping' }, after: { id: w.list, name: 'Material' } },
      { ...base, operation: 'rename_doc', itemId: w.doc.id, revision: 2, before: { title: 'Minutes' }, after: { title: 'Renovation minutes' } },
    ]);
    expect(await usage()).toMatchObject({ rename: 4, update_task: 0, create_space: 0, create_doc: 0 });
  });

  it('[core:agent-rename] the doc is found by id or by ref, and the same title again changes nothing', async () => {
    const w = await world();
    await open();

    const byId = await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'By the id' }, key());
    expect(byId.response.title).toBe('By the id');
    const again = await core.agentRenameDoc(agentCtx(), w.doc.ref, { title: ' By the id ' }, key());

    expect(again).toEqual({ replayed: false, response: { id: w.doc.id, ref: w.doc.ref, title: 'By the id', revision: 2 } });
    expect(await renameActivities()).toHaveLength(1);
  });

  it('[core:agent-rename] a name equal to the current one writes no activity, in the four tools; the response has the name', async () => {
    const w = await world();
    await open();

    const results = [
      await core.agentRenameSpace(agentCtx(), w.space, { name: 'Home' }, key()),
      await core.agentRenameFolder(agentCtx(), w.folder, { name: ' Construction' }, key()),
      await core.agentRenameList(agentCtx(), w.list, { name: 'Shopping' }, key()),
      await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Minutes' }, key()),
    ];

    expect(results.map((result) => result.replayed)).toEqual([false, false, false, false]);
    expect(results.map((result) => ('name' in result.response ? result.response.name : result.response.title))).toEqual(['Home', 'Construction', 'Shopping', 'Minutes']);
    expect(await renameActivities()).toEqual([]);
    expect((await docRow(w.doc.id))?.revision).toBe(1);
  });

  it('[core:agent-rename] an archived container and an archived doc are not_found, like one that does not exist; nothing is written or debited', async () => {
    const w = await world();
    await open();
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, w.list));
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, w.folder));
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, w.space));
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, w.doc.id));
    const missing = '019a0000-0000-7000-8000-00000000fffe';

    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: 'Another' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.agentRenameFolder(agentCtx(), w.folder, { name: 'Another' }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(core.agentRenameList(agentCtx(), w.list, { name: 'Another' }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Another' }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.agentRenameList(agentCtx(), w.list, { name: 'Shopping' }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), missing, { name: 'Another' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), 'DOC-999', { title: 'Another' }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await renameActivities()).toEqual([]);
    expect(await usage()).toMatchObject({ rename: 0 });
  });

  it('[core:agent-rename] the name follows the creation rules: blank, too long and an invalid doc locator are validation, with nothing written', async () => {
    const w = await world();
    await open();

    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: '   ' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.agentRenameFolder(agentCtx(), w.folder, { name: 'x'.repeat(201) }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.agentRenameList(agentCtx(), 'list', { name: 'Ok' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), w.doc.id, { title: '' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), 'nothing', { title: 'Ok' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await renameActivities()).toEqual([]);
    expect(await usage()).toMatchObject({ rename: 0 });
  });

  it('[core:agent-rename] the places of the connection: the place itself and what is under it are renamed; the ancestors of the place and other branches are not_found', async () => {
    const w = await world();
    const otherSpace = (await core.createSpace(fx.ctx, { name: 'Another space' }, key())).response.id;

    await open({ root: { kind: 'folder', id: w.folder } });
    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: 'Above' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), otherSpace, { name: 'Beside' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect((await core.agentRenameFolder(agentCtx(), w.folder, { name: 'The root itself' }, key())).response.name).toBe('The root itself');
    expect((await core.agentRenameList(agentCtx(), w.list, { name: 'Below' }, key())).response.name).toBe('Below');
    expect((await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Doc below' }, key())).response.title).toBe('Doc below');
    expect(await usage()).toMatchObject({ rename: 3 });
    await endSession(core, fx.ctx, grant.sessionId);

    await open({ root: { kind: 'list', id: w.list } });
    expect(await domainErrorOf(core.agentRenameFolder(agentCtx(), w.folder, { name: 'Above the place' }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: 'Above the place' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect((await core.agentRenameList(agentCtx(), w.list, { name: 'At the place' }, key())).response.name).toBe('At the place');
    expect((await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Doc at the place' }, key())).response.title).toBe('Doc at the place');
    expect(await usage()).toMatchObject({ rename: 5 });
  });

  it('[core:agent-rename] a "Local only" space (and its folders, lists and docs) is forbidden, even for the same name: the response never confirms what the agent cannot see', async () => {
    const w = await world();
    await core.setSpaceAiPolicy(fx.ctx, w.space, { aiPolicy: 'local_only' }, key());
    await open();

    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: 'New' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: 'Home' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameFolder(agentCtx(), w.folder, { name: 'Construction' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameList(agentCtx(), w.list, { name: 'New' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Minutes' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'New' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await renameActivities()).toEqual([]);
    expect(await usage()).toMatchObject({ rename: 0 });
    expect(await nameOf(spaces, w.space)).toBe('Home');
  });

  it('[core:agent-rename] the person does not use the agent renames (forbidden, before reserving the key), and the agent does not use the person\'s', async () => {
    const w = await world();
    await open();

    expect(await domainErrorOf(core.agentRenameSpace(fx.ctx, w.space, { name: 'X' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameFolder(fx.ctx, w.folder, { name: 'X' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameList(fx.ctx, w.list, { name: 'X' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.agentRenameDoc(fx.ctx, w.doc.id, { title: 'X' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.renameSpace(agentCtx(), w.space, { name: 'X' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.renameDoc(agentCtx(), w.doc.id, { title: 'X' }, key()))).toEqual({ kind: 'forbidden' });
    const reserved = await testDb.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM idempotency_keys WHERE workspace_id = $1 AND operation IN ('rename_space', 'rename_folder', 'rename_list', 'rename_doc')`,
      [fx.workspaceId],
    );
    expect(reserved.rows[0]?.total).toBe('0');
    expect(await usage()).toMatchObject({ rename: 0 });
  });

  it('[core:agent-rename] the person\'s rename keeps working with no session and writes an activity with no session', async () => {
    const w = await world();

    expect((await core.renameSpace(fx.ctx, w.space, { name: 'By the person' }, key())).response.name).toBe('By the person');
    expect((await core.renameDoc(fx.ctx, w.doc.id, { title: 'Doc by the person' }, key())).response.title).toBe('Doc by the person');
    const rows = await testDb.db
      .select({ sessionId: activity.sessionId, actorId: activity.actorId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.operation, ['rename_space', 'rename_doc'])));
    expect(rows).toEqual([
      { sessionId: null, actorId: fx.actorId },
      { sessionId: null, actorId: fx.actorId },
    ]);
  });

  it('[core:agent-rename] the same key returns the stored response with no new effect nor debit; the same key with another request is conflict idempotency', async () => {
    const w = await world();
    await open();
    const keys = { space: key(), doc: key() };

    const first = await core.agentRenameSpace(agentCtx(), w.space, { name: 'New home' }, keys.space);
    const docFirst = await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'New minutes' }, keys.doc);
    const again = await core.agentRenameSpace(agentCtx(), w.space, { name: 'New home' }, keys.space);
    const docAgain = await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'New minutes' }, keys.doc);

    expect(again).toEqual({ replayed: true, response: first.response });
    expect(docAgain).toEqual({ replayed: true, response: docFirst.response });
    expect(await renameActivities()).toHaveLength(2);
    expect(await usage()).toMatchObject({ rename: 2 });
    expect(await domainErrorOf(core.agentRenameSpace(agentCtx(), w.space, { name: 'Another name' }, keys.space))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Another title' }, keys.doc))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await nameOf(spaces, w.space)).toBe('New home');
  });
});

describe('[core:agent-rename] the scope of the renames', () => {
  it('[core:agent-rename] the space, folder and list renames need structure:write and the doc rename docs:write; without them, forbidden naming the scope, with nothing written', async () => {
    const w = await world();
    await open({ scopes: ['tasks:write', 'docs:write'] });
    for (const refused of [
      () => core.agentRenameSpace(agentCtx(), w.space, { name: 'X' }, key()),
      () => core.agentRenameFolder(agentCtx(), w.folder, { name: 'X' }, key()),
      () => core.agentRenameList(agentCtx(), w.list, { name: 'X' }, key()),
    ]) {
      expect(await domainErrorOf(refused())).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    }
    expect((await core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'Com docs:write' }, key())).response.title).toBe('Com docs:write');

    await open({ scopes: ['structure:write'] });
    expect(await domainErrorOf(core.agentRenameDoc(agentCtx(), w.doc.id, { title: 'X' }, key()))).toEqual({ kind: 'forbidden', scope: 'docs:write' });
    expect((await core.agentRenameList(agentCtx(), w.list, { name: 'Com structure:write' }, key())).response.name).toBe('Com structure:write');
    expect(await renameActivities()).toHaveLength(2);
  });
});
