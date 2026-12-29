import { FOLDER_OUTSIDE_SPACE, FOLDER_TOO_DEEP, type AgentRootInput, type DomainError } from '@physalis/contracts';
import {
  createAgentActor,
  createCoreFixture,
  createLink,
  endSession,
  grantAgentSession,
  holdLock,
  waitFor,
  waitingSessions,
  openTestDb,
  structureActivity,
  structureSnapshot,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { indexItem } from '../../brain/index.ts';
import { getHierarchy } from './hierarchy.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

const TODAY = '2026-11-29';

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the subfolders');
});

const key = () => randomUUID();

async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function folderIn(parentFolderId: string | null, name: string, ctx: CoreFixture['ctx'] | AgentGrant['ctx'] = fx.ctx): Promise<string> {
  return (await core.createFolder(ctx, { spaceId: fx.spaceId, parentFolderId, name }, key())).response.id;
}

async function listIn(folderId: string | null, name: string, ctx: CoreFixture['ctx'] | AgentGrant['ctx'] = fx.ctx): Promise<string> {
  return (await core.createList(ctx, { spaceId: fx.spaceId, folderId, name }, key())).response.id;
}

async function taskIn(listId: string, title: string, ctx: CoreFixture['ctx'] | AgentGrant['ctx'] = fx.ctx) {
  const { response } = await core.createTask(ctx, { listId, title }, key());
  return core.getTask(fx.ctx, response.id);
}

async function tree() {
  await testDb.pool.query(`UPDATE spaces SET name = 'Work' WHERE id = $1`, [fx.spaceId]);
  const clients = await folderIn(null, 'Clients');
  const actives = await folderIn(clients, 'Active');
  const acme = await folderIn(actives, 'Acme');
  const irma = await folderIn(null, 'Sibling');
  const deliveries = await listIn(acme, 'Deliveries');
  const prospecting = await listIn(clients, 'Prospecting');
  const standalone = await listIn(irma, 'Standalone');
  return { clients, actives, acme, irma, deliveries, prospecting, standalone };
}

async function archiveFolder(folderId: string): Promise<void> {
  await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [folderId]);
}

async function agent(options: { root?: AgentRootInput; tokenRoot?: AgentRootInput } = {}): Promise<AgentGrant> {
  const actor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID().slice(0, 8)}` });
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: actor.id, ...options });
}

describe('[core:create-subfolder] create_folder inside a folder', () => {
  it('[core:create-subfolder] creates down to the fourth level, each folder at the end of its parent, with the parent in the activity', async () => {
    const first = await folderIn(null, 'Level 1');
    const second = await folderIn(first, 'Level 2');
    const sibling = await folderIn(first, 'Level 2b');
    const third = await folderIn(second, 'Level 3');
    const fourth = await folderIn(third, 'Level 4');

    const rows = await testDb.pool.query<{ id: string; parent_folder_id: string | null; path_ids: string[]; position: string }>(
      'SELECT id, parent_folder_id, path_ids::text[] AS path_ids, position FROM folders WHERE workspace_id = $1 ORDER BY cardinality(path_ids), position',
      [fx.workspaceId],
    );
    expect(rows.rows.map((row) => [row.id, row.parent_folder_id, row.path_ids])).toEqual([
      [first, null, [first]],
      [second, first, [first, second]],
      [sibling, first, [first, sibling]],
      [third, second, [first, second, third]],
      [fourth, third, [first, second, third, fourth]],
    ]);
    const position = (id: string) => rows.rows.find((row) => row.id === id)?.position;
    expect(position(second)).toBe(position(first));
    expect(position(third)).toBe(position(first));
    expect(position(sibling)).not.toBe(position(second));
    const after = (await structureActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'create_folder').map((entry) => entry.after);
    expect(after).toContainEqual({ id: fourth, name: 'Level 4', spaceId: fx.spaceId, parentFolderId: third });
    expect(after).toContainEqual({ id: first, name: 'Level 1', spaceId: fx.spaceId, parentFolderId: null });

    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    const top = spaces[0]?.folders.find((folder) => folder.id === first);
    expect(top?.folders.map((folder) => folder.name)).toEqual(['Level 2', 'Level 2b']);
    expect(top?.folders[0]?.folders[0]?.folders[0]?.id).toBe(fourth);
  });

  it('[core:create-subfolder] refuses the fifth level, a parent in another space, a missing parent and one under an archived folder, writing nothing', async () => {
    const first = await folderIn(null, 'Level 1');
    const second = await folderIn(first, 'Level 2');
    const third = await folderIn(second, 'Level 3');
    const fourth = await folderIn(third, 'Level 4');
    const otherSpace = (await core.createSpace(fx.ctx, { name: 'Another' }, key())).response.id;
    const before = await structureSnapshot(testDb.db, fx.workspaceId);

    expect(await domainErrorOf(folderIn(fourth, 'Fifth'))).toEqual({ kind: 'validation', issues: [{ path: ['parentFolderId'], code: FOLDER_TOO_DEEP }] });
    expect(await domainErrorOf(core.createFolder(fx.ctx, { spaceId: otherSpace, parentFolderId: first, name: 'Outside' }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['parentFolderId'], code: FOLDER_OUTSIDE_SPACE }],
    });
    expect(await domainErrorOf(folderIn(randomUUID(), 'Without parent'))).toMatchObject({ kind: 'not_found', resource: 'folder' });
    await archiveFolder(second);
    expect(await domainErrorOf(folderIn(third, 'Under archived one'))).toMatchObject({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(listIn(third, 'List under archived'))).toMatchObject({ kind: 'not_found', resource: 'folder' });
    await testDb.pool.query('UPDATE folders SET archived_at = null WHERE id = $1', [second]);
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });

  it('[core:create-subfolder] the agent creates inside a folder place at any level, and outside it is the not_found of the container', async () => {
    const { clients, actives, irma } = await tree();
    const grant = await agent({ root: { kind: 'folder', id: clients } });

    const deep = await folderIn(actives, 'Of the agent', grant.ctx);
    const below = await folderIn(deep, 'Below the created one', grant.ctx);
    expect(await domainErrorOf(folderIn(irma, 'In the sibling', grant.ctx))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(folderIn(null, 'In the space', grant.ctx))).toEqual({ kind: 'not_found', resource: 'space' });
    const writes = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    expect(writes.items.map((write) => [write.operation, write.target.name, write.target.folderId])).toEqual(
      expect.arrayContaining([
        ['create_folder', 'Of the agent', actives],
        ['create_folder', 'Below the created one', deep],
      ]),
    );
    expect(below).not.toBe(deep);
  });
});

describe('[core:subfolder-scope-reads] a root on a folder reaches every level below it', () => {
  it('[core:subfolder-scope-reads] the token tree starts at the root folder with its subfolders depth first, and the list path starts at the root', async () => {
    const { clients, actives, acme, deliveries, prospecting, standalone } = await tree();
    const atTop = await agent({ root: { kind: 'folder', id: clients } });
    const atMiddle = await agent({ root: { kind: 'folder', id: actives } });

    const top = await core.listHierarchyInScope(atTop.ctx);
    expect(top.places.map((place) => place.path)).toEqual([['Work', 'Clients']]);
    expect(top.nodes.map((node) => [node.kind, node.name, node.kind === 'folder' ? node.parentFolderId : null])).toEqual([
      ['folder', 'Clients', null],
      ['folder', 'Active', clients],
      ['folder', 'Acme', actives],
      ['list', 'Deliveries', null],
      ['list', 'Prospecting', null],
    ]);
    const middle = await core.listHierarchyInScope(atMiddle.ctx);
    expect(middle.places.map((place) => place.path)).toEqual([['Work', 'Clients', 'Active']]);
    expect(middle.nodes.map((node) => node.name)).toEqual(['Active', 'Acme', 'Deliveries']);
    expect(middle.nodes[0]).toMatchObject({ kind: 'folder', parentFolderId: null });

    expect((await core.getListPath(fx.ctx, deliveries)).folders.map((folder) => folder.name)).toEqual(['Clients', 'Active', 'Acme']);
    expect((await core.getListPath(atMiddle.ctx, deliveries)).folders.map((folder) => folder.name)).toEqual(['Active', 'Acme']);
    const listToken = await agent({ root: { kind: 'list', id: deliveries } });
    expect((await core.getListPath(listToken.ctx, deliveries)).folders).toEqual([]);
    expect(await domainErrorOf(core.getListPath(atMiddle.ctx, prospecting))).toMatchObject({ kind: 'not_found' });
    expect(await domainErrorOf(core.getListPath(atTop.ctx, standalone))).toMatchObject({ kind: 'not_found' });
    expect(acme).not.toBe(actives);
  });

  it('[core:subfolder-scope-reads] tasks and docs at the bottom are read through a root at the top; a sibling root does not reach them', async () => {
    const { clients, acme, irma, deliveries } = await tree();
    const task = await taskIn(deliveries, 'Contract from Acme');
    const doc = (await core.createDoc(fx.ctx, { title: 'Notes from Acme', location: { kind: 'folder', id: acme } }, key())).response;
    const atTop = await agent({ root: { kind: 'folder', id: clients } });
    const atSibling = await agent({ root: { kind: 'folder', id: irma } });

    expect((await core.getTask(atTop.ctx, task.id)).id).toBe(task.id);
    expect(await domainErrorOf(core.getTask(atSibling.ctx, task.id))).toMatchObject({ kind: 'not_found' });
    expect((await core.listDocs(atTop.ctx, { folderId: acme })).items.map((item) => item.ref)).toEqual([doc.ref]);
    expect((await core.listDocs(atSibling.ctx, {})).items).toEqual([]);
    expect(await domainErrorOf(core.listDocs(atSibling.ctx, { folderId: acme }))).toMatchObject({ kind: 'not_found' });
    expect((await core.findTasks(atTop.ctx, { today: TODAY })).items.map((item) => [item.title, item.listPath])).toEqual([
      ['Contract from Acme', 'Work › Clients › Active › Acme › Deliveries'],
    ]);
    expect((await core.findTasks(atSibling.ctx, { today: TODAY })).items).toEqual([]);
  });

  it('[core:subfolder-scope-reads] an archived folder hides everything below it, at any level', async () => {
    const { clients, actives, acme, deliveries, prospecting } = await tree();
    const task = await taskIn(deliveries, 'Hidden one');
    const atTop = await agent({ root: { kind: 'folder', id: clients } });
    await archiveFolder(actives);

    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    expect(spaces[0]?.folders.find((folder) => folder.id === clients)?.folders).toEqual([]);
    expect((await core.listHierarchyInScope(atTop.ctx)).nodes.map((node) => node.name)).toEqual(['Clients', 'Prospecting']);
    expect(await domainErrorOf(core.getListPath(fx.ctx, deliveries))).toMatchObject({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.getTask(atTop.ctx, task.id))).toMatchObject({ kind: 'not_found' });
    expect((await core.findTasks(fx.ctx, { today: TODAY })).items.map((item) => item.title)).not.toContain('Hidden one');
    const withAcmeRoot = await domainErrorOf(agent({ root: { kind: 'folder', id: acme } }));
    expect(withAcmeRoot).toMatchObject({ kind: 'not_found', resource: 'folder' });
    expect((await core.getListPath(fx.ctx, prospecting)).folders.map((folder) => folder.name)).toEqual(['Clients']);
  });
});

describe('[core:subfolder-agent-writes] the agent writes below a folder place at any level', () => {
  it('[core:subfolder-agent-writes] task, doc, rename and link inside the place at the top; the sibling is not_found', async () => {
    const { clients, actives, acme, irma, deliveries, standalone } = await tree();
    const outside = await taskIn(standalone, 'From the sibling');
    const grant = await agent({ root: { kind: 'folder', id: clients } });

    const task = await taskIn(deliveries, 'Of the agent', grant.ctx);
    expect(task.listId).toBe(deliveries);
    expect(await domainErrorOf(taskIn(standalone, 'Outside', grant.ctx))).toEqual({ kind: 'not_found', resource: 'list' });
    const doc = (await core.createAgentDoc(grant.ctx, { title: "The agent's doc", location: { kind: 'folder', id: acme } }, key())).response;
    expect(await domainErrorOf(core.createAgentDoc(grant.ctx, { title: 'Outside', location: { kind: 'folder', id: irma } }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });
    await core.agentArchiveDoc(grant.ctx, doc.ref, key());
    await core.agentRestoreDoc(grant.ctx, doc.ref, key());

    await core.agentRenameFolder(grant.ctx, actives, { name: 'Active 2026' }, key());
    expect(await domainErrorOf(core.agentRenameFolder(grant.ctx, irma, { name: 'Sibling renamed' }, key()))).toEqual({ kind: 'not_found', resource: 'folder' });

    const other = await taskIn(deliveries, 'Other from the agent', grant.ctx);
    await core.agentLinkTasks(grant.ctx, task.id, { otherTaskId: other.id, kind: 'blocks' }, key());
    expect(await domainErrorOf(core.agentLinkTasks(grant.ctx, task.id, { otherTaskId: outside.id, kind: 'related' }, key()))).toMatchObject({ kind: 'not_found' });

    expect(await domainErrorOf(core.agentRenameFolder(grant.ctx, randomUUID(), { name: 'Without folder' }, key()))).toMatchObject({ kind: 'not_found', resource: 'folder' });
    const names = await testDb.pool.query<{ name: string }>('SELECT name FROM folders WHERE id = ANY($1) ORDER BY name', [[actives, irma]]);
    expect(names.rows.map((row) => row.name)).toEqual(['Active 2026', 'Sibling']);
  });

  it('[core:subfolder-agent-writes] importing again the same note (task at the bottom, doc in a list) returns the item that exists, inside the root', async () => {
    const { clients, deliveries, prospecting } = await tree();
    const grant = await agent({ root: { kind: 'folder', id: clients } });
    const source = (externalId: string) => ({ system: 'obsidian', account: 'Vault', externalId }) as const;

    const task = await core.createTask(grant.ctx, { listId: deliveries, title: 'Note imported', source: source('notes/task.md') }, key());
    const again = await core.createTask(grant.ctx, { listId: deliveries, title: 'Note imported', source: source('notes/task.md') }, key());
    expect(again.response.id).toBe(task.response.id);
    expect(again.replayed).toBe(true);
    const doc = await core.createAgentDoc(grant.ctx, { title: 'Imported doc', location: { kind: 'list', id: prospecting }, source: source('notes/doc.md') }, key());
    const docAgain = await core.createAgentDoc(grant.ctx, { title: 'Imported doc', location: { kind: 'list', id: prospecting }, source: source('notes/doc.md') }, key());
    expect(docAgain.response.id).toBe(doc.response.id);
    const everywhere = await agent();
    const direct = await core.createAgentDoc(everywhere.ctx, { title: 'In the space list', location: { kind: 'list', id: fx.listId }, source: source('notes/direct.md') }, key());
    const directAgain = await core.createAgentDoc(everywhere.ctx, { title: 'In the space list', location: { kind: 'list', id: fx.listId }, source: source('notes/direct.md') }, key());
    expect(directAgain.response.id).toBe(direct.response.id);
  });

  it('[core:subfolder-agent-writes] a folder place at the bottom does not reach the folder above it, and editing the places to the folder above reaches it', async () => {
    const { clients, actives, acme, deliveries, prospecting } = await tree();
    const grant = await agent({ root: { kind: 'folder', id: acme } });

    await taskIn(deliveries, 'At the bottom', grant.ctx);
    expect(await domainErrorOf(taskIn(prospecting, 'Above', grant.ctx))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(folderIn(actives, 'Beside', grant.ctx))).toEqual({ kind: 'not_found', resource: 'folder' });

    const edited = await core.updateConnection(fx.ctx, grant.tokenId, { places: [{ kind: 'folder', id: acme }, { kind: 'folder', id: clients }] }, key(), new Date());
    expect(edited.response.places.map((place) => ({ kind: place.kind, id: place.kind === 'workspace' ? null : place.id }))).toEqual([{ kind: 'folder', id: clients }]);
    await taskIn(prospecting, 'Above after expanding', grant.ctx);
  });

  it('[core:subfolder-agent-writes] a plan to move into a list at the bottom keeps the whole path of names', async () => {
    const { clients, deliveries, prospecting } = await tree();
    const task = await taskIn(prospecting, 'Change list');
    const grant = await agent({ root: { kind: 'folder', id: clients } });

    const { response: plan } = await core.proposePlan(grant.ctx, { kind: 'move', title: 'Move to the bottom', taskIds: [task.id], toListId: deliveries }, key());
    const read = JSON.stringify(await core.getPlan(fx.ctx, plan.id));
    expect(read).toContain('Work › Clients › Active › Acme › Deliveries');
    expect(read).toContain('Work › Clients › Prospecting');
  });
});

describe('[core:subfolder-session-undo] the session undo with nested folders', () => {
  it('[core:subfolder-session-undo] archives the folders the session created from the bottom up, and keeps the ones that hold something of the person', async () => {
    const grant = await agent();
    const top = await folderIn(null, 'Top from the agent', grant.ctx);
    const middle = await folderIn(top, 'Middle from the agent', grant.ctx);
    const bottom = await folderIn(middle, 'Bottom from the agent', grant.ctx);
    const list = await listIn(bottom, 'List of the bottom', grant.ctx);
    const kept = await folderIn(null, 'Top with doc', grant.ctx);
    const keptChild = await folderIn(kept, 'Child with doc', grant.ctx);
    await endSession(core, fx.ctx, grant.sessionId);
    await core.createDoc(fx.ctx, { title: "The person's doc", location: { kind: 'folder', id: keptChild } }, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(preview.containers.map((container) => [container.name, container.effect])).toEqual([
      ['List of the bottom', 'archive'],
      ['Bottom from the agent', 'archive'],
      ['Middle from the agent', 'archive'],
      ['Child with doc', 'preserve'],
      ['Top from the agent', 'archive'],
      ['Top with doc', 'preserve'],
    ]);
    const { response } = await core.undoAgentSession(fx.ctx, grant.sessionId, key());
    expect(response.containers).toEqual(preview.containers);

    const archived = await testDb.pool.query<{ id: string }>('SELECT id FROM folders WHERE workspace_id = $1 AND archived_at IS NOT NULL', [fx.workspaceId]);
    expect(new Set(archived.rows.map((row) => row.id))).toEqual(new Set([top, middle, bottom]));
    const { spaces } = await getHierarchy(testDb.db, fx.ctx);
    expect(spaces[0]?.folders.map((folder) => [folder.name, folder.folders.map((child) => child.name)])).toEqual([['Top with doc', ['Child with doc']]]);
    expect(list).not.toBe(bottom);
  });
});

describe('[core:subfolder-paths] the paths of names with every folder level', () => {
  it('[core:subfolder-paths] the chat sources of a task, a doc and a list at the bottom carry the whole path', async () => {
    const { acme, deliveries } = await tree();
    const task = await taskIn(deliveries, 'Task of the bottom');
    const doc = (await core.createDoc(fx.ctx, { title: 'Doc of the bottom', location: { kind: 'folder', id: acme } }, key())).response;

    expect((await core.readChatSource(fx.ctx, task.ref, { hideLocalOnly: false, query: null }))?.where).toBe('Work › Clients › Active › Acme › Deliveries');
    expect((await core.readChatSource(fx.ctx, doc.ref, { hideLocalOnly: false, query: null }))?.where).toBe('Work › Clients › Active › Acme');
    const listed = await core.listChatTasks(fx.ctx, { listId: deliveries }, { hideLocalOnly: false });
    expect(listed?.map((source) => source.where)).toEqual(['Work › Clients › Active › Acme › Deliveries']);
  });

  it('[core:subfolder-paths] the Trash shows a task of a list under an archived folder as unavailable, at any level', async () => {
    const { actives, deliveries } = await tree();
    const task = await taskIn(deliveries, 'To the trash');
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: task.revision }, key());
    const available = async () => (await core.listTrash(fx.ctx, {})).items.find((item) => item.kind === 'task' && item.task.id === task.id);

    expect(await available()).toMatchObject({ origin: { available: true, folderName: 'Acme' } });
    await archiveFolder(actives);
    expect(await available()).toMatchObject({ origin: { available: false } });
  });
});

describe('[core:create-subfolder] idempotency of create_folder with the parent', () => {
  it('[core:create-subfolder] the repeat returns the same folder, and the same key with another parent is a conflict', async () => {
    const first = await folderIn(null, 'Parent');
    const other = await folderIn(null, 'Another parent');
    const request = { spaceId: fx.spaceId, parentFolderId: first, name: 'Child' };

    const created = await core.createFolder(fx.ctx, request, 'child-1');
    const again = await core.createFolder(fx.ctx, request, 'child-1');
    expect(again).toEqual({ response: created.response, replayed: true });
    expect(await domainErrorOf(core.createFolder(fx.ctx, { ...request, parentFolderId: other }, 'child-1'))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    const top = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'At the top' }, 'top-1');
    expect(await core.createFolder(fx.ctx, { spaceId: fx.spaceId, parentFolderId: null, name: 'At the top' }, 'top-1')).toEqual({ response: top.response, replayed: true });
  });
});

describe('[core:subfolder-scope-reads] every level of root and the archived folder in the middle', () => {
  it('[core:subfolder-scope-reads] search and context reach the subtree of the root, and a root on the space or on the list at the bottom too', async () => {
    const { clients, actives, irma, deliveries } = await tree();
    const word = `Chimera${randomUUID().slice(0, 6)}`;
    const deep = await taskIn(deliveries, `${word} of the bottom`);
    const near = await taskIn(deliveries, `${word} neighbor`);
    await core.createTaskLink(fx.ctx, deep.id, { otherTaskId: near.id, relation: 'related' }, key());
    const refsOf = async (root: AgentRootInput) => {
      const grant = await agent({ root: root });
      return JSON.stringify((await core.search(grant.ctx, { q: word })).items);
    };

    for (const root of [{ kind: 'space', id: fx.spaceId }, { kind: 'folder', id: clients }, { kind: 'folder', id: actives }, { kind: 'list', id: deliveries }] as const) {
      expect(await refsOf(root)).toContain(deep.ref);
    }
    expect(await refsOf({ kind: 'folder', id: irma })).not.toContain(deep.ref);
    const atMiddle = await agent({ root: { kind: 'folder', id: actives } });
    expect(JSON.stringify(await core.expandContext(atMiddle.ctx, { ref: deep.ref }))).toContain(near.ref);
    const atSibling = await agent({ root: { kind: 'folder', id: irma } });
    expect(await domainErrorOf(core.expandContext(atSibling.ctx, { ref: deep.ref }))).toMatchObject({ kind: 'not_found' });
  });

  it('[core:subfolder-scope-reads] a full page of find_tasks filters the root in the query, before the limit', async () => {
    const { actives, deliveries, standalone } = await tree();
    for (const n of [1, 2, 3]) await taskIn(standalone, `Outside ${String(n)}`);
    for (const n of [1, 2]) await taskIn(deliveries, `Inside ${String(n)}`);
    const atMiddle = await agent({ root: { kind: 'folder', id: actives } });

    const page = await core.findTasks(atMiddle.ctx, { today: TODAY, limit: 2 });
    expect(page.items.map((item) => item.title).sort()).toEqual(['Inside 1', 'Inside 2']);
  });

  it('[core:subfolder-scope-reads] restoring a doc under an archived folder in the middle is location_archived, for the person and for the agent, who still reaches it', async () => {
    const { clients, actives, acme } = await tree();
    const doc = (await core.createDoc(fx.ctx, { title: 'Doc under the middle', location: { kind: 'folder', id: acme } }, key())).response;
    const other = (await core.createDoc(fx.ctx, { title: 'active doc under the middle', location: { kind: 'folder', id: acme } }, key())).response;
    await core.archiveDoc(fx.ctx, doc.ref, key());
    const grant = await agent({ root: { kind: 'folder', id: clients } });
    await archiveFolder(actives);

    const archived = { kind: 'validation', issues: [{ path: ['doc'], code: 'location_archived' }] };
    expect(await domainErrorOf(core.restoreDoc(fx.ctx, doc.ref, key()))).toEqual(archived);
    expect(await domainErrorOf(core.agentRestoreDoc(grant.ctx, doc.ref, key()))).toEqual(archived);
    await core.agentArchiveDoc(grant.ctx, other.ref, key());
    expect(await domainErrorOf(core.agentRestoreDoc(grant.ctx, other.ref, key()))).toEqual(archived);
  });
});

describe('[core:subfolder-agent-writes] lists, updates and "Local only" below the session root', () => {
  it('[core:subfolder-agent-writes] creates a list in a subfolder; updating outside the token root is not_found; in a "Local only" space it is refused', async () => {
    const { clients, actives, standalone } = await tree();
    const outside = await taskIn(standalone, 'Outside the root');
    const grant = await agent({ root: { kind: 'folder', id: clients } });

    const list = await listIn(actives, 'Agent list', grant.ctx);
    expect((await core.getListPath(fx.ctx, list)).folders.map((folder) => folder.name)).toEqual(['Clients', 'Active']);
    expect(await domainErrorOf(core.updateTask(grant.ctx, { taskId: outside.id, expectedRevision: outside.revision, changes: { title: 'Changed' } }, key()))).toMatchObject({ kind: 'not_found' });

    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    expect(await domainErrorOf(folderIn(actives, 'In Local only', grant.ctx))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:subfolder-session-undo] the matrix of nested containers', () => {
  it('[core:subfolder-session-undo] a subfolder the session created inside a folder of the person is archived and the folder of the person stays; a folder of the session with a live subfolder of the person is kept', async () => {
    const personFolder = await folderIn(null, 'From the person');
    const grant = await agent();
    const inPerson = await folderIn(personFolder, "From the session in the person's folder", grant.ctx);
    const sessionTop = await folderIn(null, "From the session with the person's child", grant.ctx);
    const sessionEmpty = await folderIn(sessionTop, 'From the session, empty', grant.ctx);
    await endSession(core, fx.ctx, grant.sessionId);
    await folderIn(sessionTop, 'Child alive of the person');

    const { response } = await core.undoAgentSession(fx.ctx, grant.sessionId, key());
    expect(response.containers.map((container) => [container.name, container.effect, container.reason])).toEqual([
      ["From the session in the person's folder", 'archive', 'created_by_session'],
      ['From the session, empty', 'archive', 'created_by_session'],
      ["From the session with the person's child", 'preserve', 'container_not_empty'],
    ]);
    const archived = await testDb.pool.query<{ id: string }>('SELECT id FROM folders WHERE workspace_id = $1 AND archived_at IS NOT NULL', [fx.workspaceId]);
    expect(new Set(archived.rows.map((row) => row.id))).toEqual(new Set([inPerson, sessionEmpty]));
  });
});

describe('[core:subfolder-paths] four folder levels in every path of names', () => {
  it('[core:subfolder-paths] find_tasks, the root path, the plans and the indexed text carry the four levels', async () => {
    const { acme, prospecting } = await tree();
    const contracts = await folderIn(acme, 'Contracts');
    const renewals = await listIn(contracts, 'Renewals');
    const path = 'Work › Clients › Active › Acme › Contracts › Renewals';
    const task = await taskIn(renewals, 'On the fourth level');

    expect((await core.findTasks(fx.ctx, { today: TODAY, listIds: [renewals] })).items.map((item) => item.listPath)).toEqual([path]);
    const atBottom = await agent({ root: { kind: 'folder', id: contracts } });
    expect((await core.listHierarchyInScope(atBottom.ctx)).places.map((place) => place.path)).toEqual([['Work', 'Clients', 'Active', 'Acme', 'Contracts']]);
    const everywhere = await agent();
    const moved = await taskIn(prospecting, 'Going to the fourth level');
    const { response: plan } = await core.proposePlan(everywhere.ctx, { kind: 'move', title: 'To the bottom', taskIds: [moved.id], toListId: renewals }, key());
    expect(JSON.stringify(await core.getPlan(fx.ctx, plan.id))).toContain(path);

    expect(await indexItem(testDb.db, fx.workspaceId, task.id)).toBe('published');
    const texts = await testDb.pool.query<{ text: string }>('SELECT text FROM chunks WHERE workspace_id = $1 AND item_id = $2', [fx.workspaceId, task.id]);
    expect(texts.rows.some((row) => row.text.includes(path))).toBe(true);
  });
});

describe('[core:subfolder-agent-writes] renaming a subfolder archived at the same time', () => {
  it('[core:subfolder-agent-writes] the rename that waited for the row of a folder archived meanwhile is not_found, with nothing written', async () => {
    const { clients, acme } = await tree();
    const grant = await agent({ root: { kind: 'folder', id: clients } });
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`update folders set archived_at = now() where id = ${acme}`));

    const renaming = domainErrorOf(core.agentRenameFolder(grant.ctx, acme, { name: 'Acme renamed' }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= 1, { timeoutMs: 10_000, description: 'the rename waits for the folder row' });
    await held.release();

    expect(await renaming).toEqual({ kind: 'not_found', resource: 'folder' });
    const row = await testDb.pool.query<{ name: string }>('SELECT name FROM folders WHERE id = $1', [acme]);
    expect(row.rows).toEqual([{ name: 'Acme' }]);
  });
});

describe('[core:subfolder-scope-reads] an archived folder in the middle, read through a root at the bottom and by the chat', () => {
  it('[core:subfolder-scope-reads] a token rooted at the bottom reads nothing below the archived folder: task, doc, find_tasks, search, list_docs and context', async () => {
    const { clients, actives, acme, deliveries } = await tree();
    const word = `Basilisco${randomUUID().slice(0, 6)}`;
    const task = await taskIn(deliveries, `${word} from the task`);
    const near = await taskIn(deliveries, `${word} neighbor`);
    await core.createTaskLink(fx.ctx, task.id, { otherTaskId: near.id, relation: 'related' }, key());
    const doc = (await core.createDoc(fx.ctx, { title: `${word} do doc`, location: { kind: 'folder', id: acme } }, key())).response;
    expect(await indexItem(testDb.db, fx.workspaceId, doc.id)).toBe('published');
    const atBottom = await agent({ root: { kind: 'folder', id: acme } });
    const atTop = await agent({ root: { kind: 'folder', id: clients } });
    const refsOf = async (grant: AgentGrant) => (await core.search(grant.ctx, { q: word })).items.map((item) => item.ref).sort();

    for (const grant of [atBottom, atTop]) {
      expect(await refsOf(grant)).toEqual([task.ref, near.ref, doc.ref].sort());
      expect((await core.listDocs(grant.ctx, {})).items.map((item) => item.ref)).toEqual([doc.ref]);
    }
    expect((await core.getTask(atBottom.ctx, task.id)).id).toBe(task.id);
    expect(JSON.stringify(await core.expandContext(atBottom.ctx, { ref: task.ref }))).toContain(near.ref);

    await archiveFolder(actives);

    for (const grant of [atBottom, atTop]) {
      expect(await refsOf(grant)).toEqual([]);
      expect((await core.listDocs(grant.ctx, {})).items).toEqual([]);
      expect((await core.findTasks(grant.ctx, { today: TODAY })).items).toEqual([]);
      expect(await domainErrorOf(core.getTask(grant.ctx, task.id))).toMatchObject({ kind: 'not_found' });
      expect(await domainErrorOf(core.expandContext(grant.ctx, { ref: task.ref }))).toMatchObject({ kind: 'not_found' });
      expect(await domainErrorOf(core.expandContext(grant.ctx, { ref: doc.ref }))).toMatchObject({ kind: 'not_found' });
    }
  });

  it('[core:subfolder-scope-reads] the chat does not read nor offer what is below the archived folder: list tasks, context expansion, the + menu and the Brain list_docs', async () => {
    const { actives, acme, deliveries, prospecting } = await tree();
    const word = `Grifo${randomUUID().slice(0, 6)}`;
    const deep = await taskIn(deliveries, `${word} of the bottom`);
    const near = await taskIn(prospecting, `${word} from above`);
    const doc = (await core.createDoc(fx.ctx, { title: `${word} do doc`, location: { kind: 'folder', id: acme } }, key())).response;
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: near.id, toItemId: deep.id, authorActorId: fx.actorId });
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: near.id, toItemId: doc.id, authorActorId: fx.actorId });
    const options = { hideLocalOnly: false };
    const contextRefs = async () => ((await core.expandChatContext(fx.ctx, near.ref, 1, options)) ?? []).map((source) => source.ref);
    const offeredLists = async () => (await core.listChatContextOptions(fx.ctx, { kind: 'list' })).items.map((item) => item.id);
    const brainDocs = async () => (await core.listChatDocs(fx.ctx, { query: word }, options)).map((item) => item.ref);

    expect((await core.listChatTasks(fx.ctx, { listId: deliveries }, options))?.map((source) => source.ref)).toEqual([deep.ref]);
    expect(await contextRefs()).toEqual(expect.arrayContaining([near.ref, deep.ref, doc.ref]));
    expect(await offeredLists()).toEqual(expect.arrayContaining([deliveries, prospecting]));
    expect(await brainDocs()).toEqual([doc.ref]);

    await archiveFolder(actives);

    expect(await core.listChatTasks(fx.ctx, { listId: deliveries }, options)).toBeNull();
    expect((await core.listChatTasks(fx.ctx, { listId: prospecting }, options))?.map((source) => source.ref)).toEqual([near.ref]);
    expect(await contextRefs()).toEqual([near.ref]);
    expect(await offeredLists()).toContain(prospecting);
    expect(await offeredLists()).not.toContain(deliveries);
    expect(await brainDocs()).toEqual([]);
  });
});
