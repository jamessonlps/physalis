import { AgentRoot, type AgentRootInput, type ExecutionContextInput } from '@physalis/contracts';
import { folders, lists, spaces } from '@physalis/db';
import { addStatus, createCoreFixture, createFolder, createList, createSpace, issueConnection, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { getHierarchy } from './hierarchy.ts';
import { getListStatuses } from './hierarchy-reads.ts';
import { listHierarchyInScope } from './scoped-hierarchy.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the small readings');
});

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const NOT_FOUND_LIST = { kind: 'not_found', resource: 'list' };

async function archiveList(id: string): Promise<void> {
  await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, id));
}
async function archiveFolder(id: string): Promise<void> {
  await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, id));
}
async function archiveSpace(id: string): Promise<void> {
  await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, id));
}

describe('[core:list-statuses] the statuses of a list', () => {
  it('[core:list-statuses] returns id, name and group in hierarchy order: group, position and id', async () => {
    await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'a0', name: 'Canceled' });
    await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'active', position: 'a1', name: 'Review A' });
    await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'active', position: 'a1', name: 'Review B' });
    await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'not_started', position: 'B9', name: 'Idea' });

    const result = await getListStatuses(testDb.db, fx.ctx, fx.listId);

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);
    const expected = (tree[0]?.lists[0]?.statuses ?? []).map(({ id, name, group }) => ({ id, name, group }));
    expect(expected.length).toBe(7);
    expect(result).toEqual(expected);
    expect(result.map((status) => status.group)).toEqual(['not_started', 'not_started', 'active', 'active', 'active', 'closed', 'closed']);
    expect(Object.keys(result[0] ?? {}).sort()).toEqual(['group', 'id', 'name']);
  });

  it('[core:list-statuses] folder and space lists appear, and only their own statuses', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inFolder = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });

    const result = await getListStatuses(testDb.db, fx.ctx, inFolder.list.id);

    expect(result.map((status) => status.id).sort()).toEqual([inFolder.notStarted.id, inFolder.active.id, inFolder.closed.id].sort());
  });

  it('[core:list-statuses] an archived list, in an archived folder, in an archived space, from another workspace, nonexistent or with a malformed id gives not_found', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inFolder = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const archived = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Another space', position: 'a5' });
    const inOtherSpace = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id });
    const foreign = await createCoreFixture(testDb.db, 'Another workspace');
    await archiveList(archived.list.id);
    await archiveFolder(folder.id);
    await archiveSpace(otherSpace.id);

    for (const id of [archived.list.id, inFolder.list.id, inOtherSpace.list.id, foreign.listId, '019a0000-0000-7000-8000-000000009999', 'not-a-uuid']) {
      expect(await failureOf(getListStatuses(testDb.db, fx.ctx, id)), id).toEqual(NOT_FOUND_LIST);
    }
    expect((await getListStatuses(testDb.db, fx.ctx, fx.listId)).length).toBe(3);
  });

  it('[core:list-statuses] an actor from outside the workspace is refused before reading', async () => {
    const outsider = { workspaceId: fx.workspaceId, actorId: (await createCoreFixture(testDb.db)).actorId };

    expect(await failureOf(getListStatuses(testDb.db, outsider, fx.listId))).toEqual({ kind: 'forbidden' });
  });
});

async function listsUnderToken(root: AgentRootInput, owner: CoreFixture = fx): Promise<() => Promise<string[]>> {
  const { connection } = await issueConnection(core, owner.ctx, { name: `Root ${root.kind}`, scopes: [], places: [root] });
  const token: ExecutionContextInput = { workspaceId: owner.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
  return async () =>
    (await core.listHierarchyInScope(token)).nodes
      .filter((node) => node.kind === 'list')
      .map((node) => node.id)
      .sort();
}

describe('[core:lists-under-root] the lists of a space or of a folder', () => {
  it('[core:lists-under-root] the space token reaches the direct lists and those in folders, and the folder token only its own', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inFolder = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const second = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Second direct' });
    const otherSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Another space', position: 'a5' });
    await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id });

    const space = await (await listsUnderToken({ kind: 'space', id: fx.spaceId }))();
    const inside = await (await listsUnderToken({ kind: 'folder', id: folder.id }))();

    expect(space).toEqual([fx.listId, second.list.id, inFolder.list.id].sort());
    expect(inside).toEqual([inFolder.list.id]);
  });

  it('[core:lists-under-root] archived list, archived folder and archived space stay out', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inFolder = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const archived = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Archived one' });
    const space = await listsUnderToken({ kind: 'space', id: fx.spaceId });
    const inside = await listsUnderToken({ kind: 'folder', id: folder.id });
    await archiveList(archived.list.id);
    expect(await space()).toEqual([fx.listId, inFolder.list.id].sort());

    await archiveFolder(folder.id);
    expect(await space()).toEqual([fx.listId]);
    expect(await inside()).toEqual([]);

    await archiveSpace(fx.spaceId);
    expect(await space()).toEqual([]);
  });

  it('[core:lists-under-root] the folder of an archived space and a root that does not exist reach nothing', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const inside = await listsUnderToken({ kind: 'folder', id: folder.id });
    await archiveSpace(fx.spaceId);

    expect(await inside()).toEqual([]);
    for (const root of [AgentRoot.parse({ kind: 'space', id: randomUUID() }), AgentRoot.parse({ kind: 'folder', id: randomUUID() })]) {
      expect((await listHierarchyInScope(testDb.db, fx.ctx, { roots: [root], hideLocalOnly: true })).nodes).toEqual([]);
    }
  });

  it('[core:lists-under-root] agrees with getHierarchy on which lists appear under each root', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const gone = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Some' });
    const space = await listsUnderToken({ kind: 'space', id: fx.spaceId });
    await archiveList(gone.list.id);

    const { spaces: tree } = await getHierarchy(testDb.db, fx.ctx);
    const first = tree[0];
    const fromTree = [...(first?.lists ?? []), ...(first?.folders ?? []).flatMap((entry) => entry.lists)].map((list) => list.id).sort();

    expect(await space()).toEqual(fromTree);
  });
});

describe('[core:lists-under-root-isolation] root from another workspace', () => {
  it('[core:lists-under-root-isolation] the space and the folder from another workspace reach nothing, leaking no ids, a token cannot point at them, and the actor from outside is refused', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Outside workspace');
    const foreignFolder = await createFolder(testDb.db, { workspaceId: foreign.workspaceId, spaceId: foreign.spaceId });
    await createList(testDb.db, { workspaceId: foreign.workspaceId, spaceId: foreign.spaceId, folderId: foreignFolder.id });

    for (const root of [AgentRoot.parse({ kind: 'space', id: foreign.spaceId }), AgentRoot.parse({ kind: 'folder', id: foreignFolder.id })]) {
      expect((await listHierarchyInScope(testDb.db, fx.ctx, { roots: [root], hideLocalOnly: true })).nodes).toEqual([]);
      expect(await failureOf(issueConnection(core, fx.ctx, { name: 'Root from outside', scopes: [], places: [root] }))).toEqual({ kind: 'not_found', resource: root.kind });
    }
    expect(await (await listsUnderToken({ kind: 'workspace' }))()).toEqual([fx.listId]);
    expect(await (await listsUnderToken({ kind: 'space', id: foreign.spaceId }, foreign))()).toHaveLength(2);
    const outsider = { workspaceId: fx.workspaceId, actorId: foreign.actorId };
    expect(await failureOf(core.listHierarchyInScope(outsider))).toEqual({ kind: 'forbidden' });
  });
});
