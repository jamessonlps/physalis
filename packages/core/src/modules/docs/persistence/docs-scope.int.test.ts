import { FolderId, ListId, SpaceId } from '@physalis/contracts';
import { lists, spaces } from '@physalis/db';
import { createCoreFixture, createFolder, createList, createSpace, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { listDocs } from './docs.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { ReadScope } from '../../../shared/domain/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let id: { space: SpaceId; projects: FolderId; backlog: ListId; research: FolderId; readings: ListId; personal: SpaceId; diary: FolderId; journal: ListId; archivedList: ListId };
const ids = { projects: '', backlog: '', research: '', readings: '', personal: '', diary: '', journal: '', archivedList: '', otherSpace: '' };
const docs: { visible: string[]; hidden: string[] } = { visible: [], hidden: [] };

const key = () => `doc-${randomUUID()}`;

async function newDoc(title: string, location: { kind: 'space' | 'folder' | 'list'; id: string }): Promise<string> {
  return (await core.createDoc(fx.ctx, { title, location, contentMd: `Text of ${title}` }, key())).response.ref;
}

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  const { db } = testDb;
  fx = await createCoreFixture(db, 'Workspace of docs with scope');
  ids.projects = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Projects' })).id;
  ids.backlog = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.projects, name: 'Backlog' })).list.id;
  ids.research = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Research' })).id;
  ids.readings = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.research, name: 'Readings' })).list.id;
  ids.personal = (await createSpace(db, { workspaceId: fx.workspaceId, name: 'Personal', position: 'a1' })).id;
  ids.diary = (await createFolder(db, { workspaceId: fx.workspaceId, spaceId: ids.personal, name: 'Journal' })).id;
  ids.journal = (await createList(db, { workspaceId: fx.workspaceId, spaceId: ids.personal, name: 'Records' })).list.id;
  ids.archivedList = (await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: ids.projects, name: 'Archived list', position: 'a1' })).list.id;
  ids.otherSpace = (await createSpace(db, { workspaceId: fx.workspaceId, name: 'Another', position: 'a2' })).id;
  id = {
    space: SpaceId.parse(fx.spaceId),
    projects: FolderId.parse(ids.projects),
    backlog: ListId.parse(ids.backlog),
    research: FolderId.parse(ids.research),
    readings: ListId.parse(ids.readings),
    personal: SpaceId.parse(ids.personal),
    diary: FolderId.parse(ids.diary),
    journal: ListId.parse(ids.journal),
    archivedList: ListId.parse(ids.archivedList),
  };

  docs.visible.push(await newDoc('visible one', { kind: 'folder', id: ids.projects }));
  docs.hidden.push(await newDoc('outside the root A', { kind: 'space', id: fx.spaceId }));
  docs.visible.push(await newDoc('visible two', { kind: 'list', id: ids.backlog }));
  docs.hidden.push(await newDoc('so local B', { kind: 'space', id: ids.personal }));
  docs.hidden.push(await newDoc('another folder C', { kind: 'list', id: ids.readings }));
  docs.visible.push(await newDoc('visible three', { kind: 'folder', id: ids.projects }));
  docs.hidden.push(await newDoc('so local D', { kind: 'list', id: ids.journal }));
  docs.hidden.push(await newDoc('archived list E', { kind: 'list', id: ids.archivedList }));
  docs.hidden.push(await newDoc('other space F', { kind: 'space', id: ids.otherSpace }));
  await db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, ids.archivedList));
  await db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, ids.personal));
});

afterAll(async () => {
  await testDb.dispose();
});

const underProjects = (): ReadScope => ({ roots: [{ kind: 'folder', id: id.projects }], hideLocalOnly: true });
const refsOf = (page: { items: readonly { ref: string }[] }) => page.items.map((doc) => doc.ref);

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused');
}

describe('[core:mcp-docs-scope] the page is never short because of the invisible docs', () => {
  it('[core:mcp-docs-scope] with 3 visible docs and invisible ones in between, limit 2 gives 2 and then 1, newest first, with no repeat', async () => {
    const first = await listDocs(testDb.db, fx.ctx, { limit: 2 }, underProjects());
    expect(refsOf(first)).toEqual([docs.visible[2], docs.visible[1]]);
    expect(first.nextCursor).not.toBeNull();

    const second = await listDocs(testDb.db, fx.ctx, { limit: 2, cursor: first.nextCursor }, underProjects());
    expect(refsOf(second)).toEqual([docs.visible[0]]);
    expect(second.nextCursor).toBeNull();
  });

  it('[core:mcp-docs-scope] limit 1 walks the three visible docs one by one, with a cursor on each page but the last', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await listDocs(testDb.db, fx.ctx, { limit: 1, cursor }, underProjects());
      expect(page.items).toHaveLength(1);
      seen.push(...refsOf(page));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(seen).toEqual([...docs.visible].reverse());
  });

  it('[core:mcp-docs-scope] the invisible docs never show up, in no page', async () => {
    const all = refsOf(await listDocs(testDb.db, fx.ctx, { limit: 100 }, underProjects()));
    expect(all).toHaveLength(3);
    for (const hidden of docs.hidden) expect(all).not.toContain(hidden);
  });
});

describe('[core:mcp-docs-scope] the token root and the "Local only" space', () => {
  it('[core:mcp-docs-scope] without a scope, the read is the one of the API: it sees all the docs of the workspace', async () => {
    const all = refsOf(await core.listDocs(fx.ctx, { limit: 100 }));

    expect(all).toHaveLength(docs.visible.length + docs.hidden.length);
  });

  it('[core:mcp-docs-scope] workspace root: everything but the "Local only" space and the archived list', async () => {
    const all = refsOf(await listDocs(testDb.db, fx.ctx, { limit: 100 }, { roots: [{ kind: 'workspace' }], hideLocalOnly: true }));

    expect(new Set(all)).toEqual(new Set([...docs.visible, docs.hidden[0], docs.hidden[2], docs.hidden[5]]));
  });

  it('[core:mcp-docs-scope] not hiding "Local only", its docs come back (the archived list stays out)', async () => {
    const all = refsOf(await listDocs(testDb.db, fx.ctx, { limit: 100 }, { roots: [{ kind: 'workspace' }], hideLocalOnly: false }));

    expect(new Set(all)).toEqual(new Set([...docs.visible, docs.hidden[0], docs.hidden[1], docs.hidden[2], docs.hidden[3], docs.hidden[5]]));
  });

  it('[core:mcp-docs-scope] space root: the docs of the space, in its folders and lists', async () => {
    const all = refsOf(await listDocs(testDb.db, fx.ctx, { limit: 100 }, { roots: [{ kind: 'space', id: id.space }], hideLocalOnly: true }));

    expect(new Set(all)).toEqual(new Set([...docs.visible, docs.hidden[0], docs.hidden[2]]));
  });

  it('[core:mcp-docs-scope] list root: only the docs of that list, not those of the folder above it', async () => {
    const all = refsOf(await listDocs(testDb.db, fx.ctx, { limit: 100 }, { roots: [{ kind: 'list', id: id.backlog }], hideLocalOnly: true }));

    expect(all).toEqual([docs.visible[1]]);
  });

  it('[core:mcp-docs-scope] a root in the "Local only" space shows nothing while it is hidden', async () => {
    for (const root of [{ kind: 'space', id: id.personal }, { kind: 'folder', id: id.diary }, { kind: 'list', id: id.journal }] as const) {
      expect((await listDocs(testDb.db, fx.ctx, { limit: 100 }, { roots: [root], hideLocalOnly: true })).items, root.kind).toEqual([]);
    }
  });
});

describe('[core:mcp-docs-scope] the location filter', () => {
  it('[core:mcp-docs-scope] a location inside the root keeps only the docs that live directly in it', async () => {
    const inFolder = await listDocs(testDb.db, fx.ctx, { folderId: id.projects, limit: 100 }, underProjects());
    expect(new Set(refsOf(inFolder))).toEqual(new Set([docs.visible[0], docs.visible[2]]));

    const inList = await listDocs(testDb.db, fx.ctx, { listId: id.backlog, limit: 100 }, underProjects());
    expect(refsOf(inList)).toEqual([docs.visible[1]]);

    const inSpace = await listDocs(testDb.db, fx.ctx, { spaceId: id.space, limit: 100 }, { roots: [{ kind: 'space', id: id.space }], hideLocalOnly: true });
    expect(refsOf(inSpace)).toEqual([docs.hidden[0]]);
  });

  it('[core:mcp-docs-scope] a location outside the root, in the "Local only" space or archived is the same not_found as one that does not exist', async () => {
    const scope = underProjects();
    const outside = [
      [{ spaceId: id.space }, 'space'],
      [{ folderId: id.research }, 'folder'],
      [{ listId: id.readings }, 'list'],
      [{ spaceId: id.personal }, 'space'],
      [{ folderId: id.diary }, 'folder'],
      [{ listId: id.journal }, 'list'],
      [{ listId: id.archivedList }, 'list'],
    ] as const;
    for (const [location, resource] of outside) {
      const refusal = await failureOf(listDocs(testDb.db, fx.ctx, { ...location, limit: 10 }, scope));
      expect(refusal, JSON.stringify(location)).toEqual({ kind: 'not_found', resource });
    }
    const missing = [[{ spaceId: SpaceId.parse(randomUUID()) }, 'space'], [{ folderId: FolderId.parse(randomUUID()) }, 'folder'], [{ listId: ListId.parse(randomUUID()) }, 'list']] as const;
    for (const [location, resource] of missing) {
      expect(await failureOf(listDocs(testDb.db, fx.ctx, { ...location, limit: 10 }, scope))).toEqual({ kind: 'not_found', resource });
    }
  });

  it('[core:mcp-docs-scope] without a scope a location in the "Local only" space is readable, as for the person', async () => {
    const page = await core.listDocs(fx.ctx, { spaceId: id.personal, limit: 10 });
    expect(refsOf(page)).toEqual([docs.hidden[1]]);
  });
});

describe('[core:mcp-docs-scope] other workspaces', () => {
  it('[core:mcp-docs-scope] the docs of another workspace never show up, even with the root on the whole workspace', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace with docs');
    const foreign = (await core.createDoc(other.ctx, { title: 'Foreign doc', location: { kind: 'space', id: other.spaceId }, contentMd: 'x' }, key())).response.ref;

    const page = await listDocs(testDb.db, fx.ctx, { limit: 100 }, { roots: [{ kind: 'workspace' }], hideLocalOnly: true });

    expect(foreign).toMatch(/^DOC-\d+$/);
    expect(page.items.map((doc) => doc.title)).not.toContain('Foreign doc');
    expect(page.items).toHaveLength(docs.visible.length + 3);
  });
});
