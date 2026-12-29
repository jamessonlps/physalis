import { DocLocation } from '@physalis/contracts';
import { items } from '@physalis/db';
import { createCoreFixture, createFolder, createList, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the session docs');
});

const key = () => randomUUID();

describe('[core:session-totals] totals with doc writes', () => {
  it('[core:session-totals] create_doc and append_to_doc count in the per-operation count', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const doc = (await core.createAgentDoc(agent.ctx, { title: 'Notes', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: 'Text.' }, key())).response;
    await core.createAgentDoc(agent.ctx, { title: 'More notes', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'Text.' }, key());
    await core.appendToDoc(agent.ctx, doc.ref, { contentMd: 'One.' }, key());
    await core.appendToDoc(agent.ctx, doc.ref, { contentMd: 'Two.' }, key());
    await core.appendToDoc(agent.ctx, doc.ref, { contentMd: 'Three.' }, key());
    await core.editDoc(agent.ctx, doc.ref, { edits: [{ oldText: 'Text.', newText: 'Edited.' }] }, key());

    const { totals } = await core.listSessionWrites(fx.ctx, agent.sessionId, { limit: 1 });

    expect(totals).toEqual([
      { operation: 'append_to_doc', count: 3 },
      { operation: 'create_doc', count: 2 },
      { operation: 'edit_doc', count: 1 },
    ]);
  });
});

describe('[core:doc-write-in-session] doc writes in the session', () => {
  it('[core:doc-write-in-session] create_doc and append_to_doc become writes with the doc as target, the ref and the location path for each kind of location; a doc archived later still appears', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inFolder = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const make = async (title: string, location: unknown) =>
      (await core.createAgentDoc(agent.ctx, { title, location: DocLocation.parse(location), contentMd: 'Text.' }, key())).response;
    const inSpace = await make('In the space', { kind: 'space', id: fx.spaceId });
    const inFolderDoc = await make('In the folder', { kind: 'folder', id: folder.id });
    const inListDirect = await make('In the space list', { kind: 'list', id: fx.listId });
    const inListOfFolder = await make('In the list of the folder', { kind: 'list', id: inFolder.list.id });
    const appended = await core.appendToDoc(agent.ctx, inSpace.ref, { contentMd: 'More text.' }, key());
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, inFolderDoc.id));

    const { items: writes, nextCursor } = await core.listSessionWrites(fx.ctx, agent.sessionId, {});

    expect(nextCursor).toBeNull();
    expect(writes.map((write) => [write.operation, write.target.ref, write.target.name])).toEqual([
      ['append_to_doc', inSpace.ref, 'In the space'],
      ['create_doc', inListOfFolder.ref, 'In the list of the folder'],
      ['create_doc', inListDirect.ref, 'In the space list'],
      ['create_doc', inFolderDoc.ref, 'In the folder'],
      ['create_doc', inSpace.ref, 'In the space'],
    ]);
    for (const write of writes) expect(write.changes).toEqual([]);
    const targets = new Map(writes.map((write) => [write.target.id, write.target]));
    expect(targets.get(inSpace.id)).toEqual({ kind: 'doc', id: inSpace.id, ref: inSpace.ref, name: 'In the space', spaceId: fx.spaceId, folderId: null, listId: null });
    expect(targets.get(inFolderDoc.id)).toEqual({ kind: 'doc', id: inFolderDoc.id, ref: inFolderDoc.ref, name: 'In the folder', spaceId: fx.spaceId, folderId: folder.id, listId: null });
    expect(targets.get(inListDirect.id)).toEqual({ kind: 'doc', id: inListDirect.id, ref: inListDirect.ref, name: 'In the space list', spaceId: fx.spaceId, folderId: null, listId: fx.listId });
    expect(targets.get(inListOfFolder.id)).toEqual({
      kind: 'doc',
      id: inListOfFolder.id,
      ref: inListOfFolder.ref,
      name: 'In the list of the folder',
      spaceId: fx.spaceId,
      folderId: folder.id,
      listId: inFolder.list.id,
    });
    expect(appended.response.status).toBe('queued');
  });

  it('[core:doc-write-in-session] the target shows the current title, and the cursor page carries on through the doc writes', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const doc = (await core.createAgentDoc(agent.ctx, { title: 'Title from before', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }) }, key())).response;
    await core.renameDoc(fx.ctx, doc.ref, { title: 'Current title' }, key());
    await core.appendToDoc(agent.ctx, doc.id, { contentMd: 'One.' }, key());
    await core.appendToDoc(agent.ctx, doc.id, { contentMd: 'Two.' }, key());

    const first = await core.listSessionWrites(fx.ctx, agent.sessionId, { limit: 2 });
    const second = await core.listSessionWrites(fx.ctx, agent.sessionId, { limit: 2, cursor: first.nextCursor });

    expect(first.nextCursor).not.toBeNull();
    expect([...first.items, ...second.items].map((write) => [write.operation, write.target.name])).toEqual([
      ['append_to_doc', 'Current title'],
      ['append_to_doc', 'Current title'],
      ['create_doc', 'Current title'],
    ]);
    expect(second.nextCursor).toBeNull();
  });
});
