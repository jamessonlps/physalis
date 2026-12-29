import { SESSION_WRITE_OPERATIONS, type AgentRootInput } from '@physalis/contracts';
import { createAgentActor, createCoreFixture, endSession, grantAgentSession, openTestDb, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Move with agents workspace');
});

const key = () => randomUUID();
const toLocal = { from: 'allowed', to: 'local_only' } as const;

async function agent(options: { root?: AgentRootInput; tokenRoot?: AgentRootInput } = {}): Promise<AgentGrant> {
  const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID().slice(0, 8)}` });
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id, ...options });
}

async function localSpace(name: string): Promise<string> {
  const id = (await core.createSpace(fx.ctx, { name }, key())).response.id;
  await core.setSpaceAiPolicy(fx.ctx, id, { aiPolicy: 'local_only' }, key());
  return id;
}

async function archivedAt(table: 'folders' | 'lists', id: string): Promise<Date | null> {
  const result = await testDb.pool.query<{ archived_at: Date | null }>(`SELECT archived_at FROM ${table} WHERE id = $1`, [id]);
  return result.rows[0]?.archived_at ?? null;
}

describe('[core:move-vs-session-undo] the session undo after the person moved what the session created', () => {
  it('[core:move-vs-session-undo] the container moved by the person is archived where it is when empty; a list of the person moved into it keeps it (container_not_empty)', async () => {
    const grant = await agent();
    const personFolder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'From the person' }, key())).response.id;
    const empty = (await core.createFolder(grant.ctx, { spaceId: fx.spaceId, name: 'Of the agent, empty' }, key())).response.id;
    const filled = (await core.createFolder(grant.ctx, { spaceId: fx.spaceId, name: 'Of the agent with list' }, key())).response.id;
    const personList = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'List of the person' }, key())).response.id;
    await endSession(core, fx.ctx, grant.sessionId);

    await core.moveFolder(fx.ctx, empty, { spaceId: fx.spaceId, parentFolderId: personFolder, beforeFolderId: null, afterFolderId: null }, key());
    await core.moveList(fx.ctx, personList, { spaceId: fx.spaceId, folderId: filled, beforeListId: null, afterListId: null }, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(preview.containers.map((container) => [container.name, container.effect, container.reason])).toEqual(
      expect.arrayContaining([
        ['Of the agent, empty', 'archive', expect.any(String)],
        ['Of the agent with list', 'preserve', 'container_not_empty'],
      ]),
    );
    expect(preview.items).toEqual([]);
    expect(preview.renames).toEqual([]);
    await core.undoAgentSession(fx.ctx, grant.sessionId, key());
    expect(await archivedAt('folders', empty)).not.toBeNull();
    expect(await archivedAt('folders', filled)).toBeNull();
    const moved = await testDb.pool.query<{ parent_folder_id: string }>('SELECT parent_folder_id FROM folders WHERE id = $1', [empty]);
    expect(moved.rows).toEqual([{ parent_folder_id: personFolder }]);
  });

  it('[core:move-vs-session-undo] the list and the doc of the agent moved by the person to another folder, another space or a "Local only" one are archived where they are', async () => {
    const grant = await agent();
    const otherSpace = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const local = await localSpace('Local only');
    const personFolder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'From the person' }, key())).response.id;
    const toFolder = (await core.createList(grant.ctx, { spaceId: fx.spaceId, name: 'Going to the folder' }, key())).response.id;
    const toOther = (await core.createList(grant.ctx, { spaceId: fx.spaceId, name: 'Going to other space' }, key())).response.id;
    const toLocalList = (await core.createList(grant.ctx, { spaceId: fx.spaceId, name: 'Going to Local only' }, key())).response.id;
    const doc = (await core.createAgentDoc(grant.ctx, { title: "The agent's doc", location: { kind: 'space', id: fx.spaceId } }, key())).response;
    await endSession(core, fx.ctx, grant.sessionId);

    await core.moveList(fx.ctx, toFolder, { spaceId: fx.spaceId, folderId: personFolder, beforeListId: null, afterListId: null }, key());
    await core.moveList(fx.ctx, toOther, { spaceId: otherSpace, folderId: null, beforeListId: null, afterListId: null }, key());
    await core.moveList(fx.ctx, toLocalList, { spaceId: local, folderId: null, beforeListId: null, afterListId: null, aiPolicyChange: toLocal }, key());
    await core.moveDoc(fx.ctx, doc.id, { location: { kind: 'list', id: toOther }, beforeDocId: null, afterDocId: null }, key());

    const { response } = await core.undoAgentSession(fx.ctx, grant.sessionId, key());
    expect(response.docs.map((entry) => [entry.ref, entry.effect])).toEqual([[doc.ref, 'archive']]);
    for (const list of [toFolder, toOther, toLocalList]) expect(await archivedAt('lists', list)).not.toBeNull();
    const archivedDoc = await testDb.pool.query<{ list_id: string; archived: boolean }>(
      'SELECT d.list_id, i.archived_at IS NOT NULL AS archived FROM docs d JOIN items i ON i.id = d.item_id WHERE d.item_id = $1',
      [doc.id],
    );
    expect(archivedDoc.rows).toEqual([{ list_id: toOther, archived: true }]);
  });

  it('[core:move-vs-session-undo] the four moves are session writes now, but the person records hers with a null session and they stay out of the preview', async () => {
    expect(SESSION_WRITE_OPERATIONS.slice(-4)).toEqual(['move_folder', 'move_list', 'move_doc', 'reorder_space']);
    const grant = await agent();
    const created = (await core.createList(grant.ctx, { spaceId: fx.spaceId, name: 'From the session' }, key())).response.id;
    await endSession(core, fx.ctx, grant.sessionId);
    const other = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    await core.reorderSpace(fx.ctx, other, { beforeSpaceId: null, afterSpaceId: fx.spaceId }, key());
    await core.moveList(fx.ctx, fx.listId, { spaceId: other, folderId: null, beforeListId: null, afterListId: null }, key());
    await core.moveList(fx.ctx, created, { spaceId: other, folderId: null, beforeListId: null, afterListId: null }, key());
    const sessions = await testDb.pool.query<{ session_id: string | null }>(
      `SELECT session_id FROM activity WHERE workspace_id = $1 AND operation IN ('move_list', 'reorder_space')`,
      [fx.workspaceId],
    );
    expect(sessions.rows).toEqual([{ session_id: null }, { session_id: null }, { session_id: null }]);
    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(preview.moves).toEqual([]);
    expect((await core.listSessionWrites(fx.ctx, grant.sessionId, {})).items.map((write) => write.operation)).toEqual(['create_list']);
  });
});

describe('[core:move-vs-token-scope] the token root after the person moves', () => {
  const namesOf = async (grant: AgentGrant) => (await core.listHierarchyInScope(grant.ctx)).nodes.map((node) => node.name);

  it('[core:move-vs-token-scope] a list moved out of the root disappears, one moved in appears', async () => {
    const root = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Root' }, key())).response.id;
    const inside = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: root, name: 'Inside' }, key())).response.id;
    const outside = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Outside' }, key())).response.id;
    const grant = await agent({ root: { kind: 'folder', id: root } });
    expect(await namesOf(grant)).toEqual(['Root', 'Inside']);

    await core.moveList(fx.ctx, inside, { spaceId: fx.spaceId, folderId: null, beforeListId: null, afterListId: null }, key());
    await core.moveList(fx.ctx, outside, { spaceId: fx.spaceId, folderId: root, beforeListId: null, afterListId: null }, key());
    expect(await namesOf(grant)).toEqual(['Root', 'Outside']);
  });

  it('[core:move-vs-token-scope] a root moved to a "Local only" space disappears, and comes back when moved to the cloud with the confirmation', async () => {
    const local = await localSpace('Local only');
    const root = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Root' }, key())).response.id;
    await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: root, name: 'List of the root' }, key());
    const grant = await agent({ root: { kind: 'folder', id: root } });
    expect(await namesOf(grant)).toEqual(['Root', 'List of the root']);

    await core.moveFolder(fx.ctx, root, { spaceId: local, parentFolderId: null, beforeFolderId: null, afterFolderId: null, aiPolicyChange: toLocal }, key());
    expect(await namesOf(grant)).toEqual([]);
    await core.moveFolder(fx.ctx, root, { spaceId: fx.spaceId, parentFolderId: null, beforeFolderId: null, afterFolderId: null, aiPolicyChange: { from: 'local_only', to: 'allowed' } }, key());
    expect(await namesOf(grant)).toEqual(['Root', 'List of the root']);
  });

  it('[core:move-vs-token-scope] a root that is a list moved to another space, and a root folder moved into another folder, stay visible', async () => {
    const other = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const rootList = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'List root' }, key())).response.id;
    const listGrant = await agent({ root: { kind: 'list', id: rootList } });
    await core.moveList(fx.ctx, rootList, { spaceId: other, folderId: null, beforeListId: null, afterListId: null }, key());
    expect(await namesOf(listGrant)).toEqual(['List root']);

    const rootFolder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Root folder' }, key())).response.id;
    const host = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Hostess' }, key())).response.id;
    const folderGrant = await agent({ root: { kind: 'folder', id: rootFolder } });
    await core.moveFolder(fx.ctx, rootFolder, { spaceId: fx.spaceId, parentFolderId: host, beforeFolderId: null, afterFolderId: null }, key());
    expect(await namesOf(folderGrant)).toEqual(['Root folder']);
  });
});
