import { DocLocation, type ListArchivedDocsOutput } from '@physalis/contracts';
import { items } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the archived docs');
});

const key = () => randomUUID();
const where = (kind: 'space' | 'folder' | 'list', id: string) => DocLocation.parse({ kind, id });

async function newDoc(title: string, location: DocLocation = where('space', fx.spaceId), owner: CoreFixture = fx) {
  return (await core.createDoc(owner.ctx, { title, location, contentMd: `Text of ${title}` }, key())).response;
}

async function archiveTogether(ids: readonly string[]) {
  await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(inArray(items.id, [...ids]));
}

async function archiveOneByOne(ids: readonly string[]) {
  for (const id of ids) await archiveTogether([id]);
}

const titles = (page: ListArchivedDocsOutput) => page.items.map((item) => item.title);

async function pages(limit: number, q?: string): Promise<ListArchivedDocsOutput[]> {
  const result: ListArchivedDocsOutput[] = [];
  let cursor: string | null = null;
  do {
    const page: ListArchivedDocsOutput = await core.listArchivedDocs(fx.ctx, { limit, ...(q === undefined ? {} : { q }), cursor });
    result.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return result;
}

async function archivedAtOf(id: string): Promise<string> {
  const result = await testDb.pool.query<{ at: Date }>('SELECT archived_at AS at FROM items WHERE id = $1', [id]);
  return result.rows[0]?.at.toISOString() ?? '';
}

describe('[core:archived-docs-list] the list of archived docs', () => {
  it('[core:archived-docs-list] comes from the most recent to the oldest, with only archived and not deleted docs, and the total ignores the search', async () => {
    const first = await newDoc('First archived');
    const second = await newDoc('Second archived');
    const active = await newDoc('Active doc');
    const deleted = await newDoc('Deleted doc');
    const task = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Archived task' }, key())).response;
    await archiveOneByOne([first.id, second.id, deleted.id]);
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: task.revision }] }, key());

    const page = await core.listArchivedDocs(fx.ctx, {});

    expect(titles(page)).toEqual(['Second archived', 'First archived']);
    expect(page.items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(page.items.map((item) => item.ref)).toEqual([second.ref, first.ref]);
    expect(page.total).toBe(2);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.id)).not.toContain(active.id);
    expect((await core.listArchivedDocs(fx.ctx, { q: 'first' })).total).toBe(2);
    expect(page.items[0]?.archivedAt).toBe(await archivedAtOf(second.id));
  });

  it('[core:archived-docs-list] each item carries only id, ref, title, location, when and by whom, without the doc text', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inSpace = await newDoc('In the space');
    const inFolder = await newDoc('In the folder', where('folder', folder.id));
    const inList = await newDoc('In the list', where('list', fx.listId));
    await archiveOneByOne([inSpace.id, inFolder.id, inList.id]);

    const page = await core.listArchivedDocs(fx.ctx, {});

    expect(page.items.map((item) => [item.title, item.location])).toEqual([
      ['In the list', { kind: 'list', id: fx.listId }],
      ['In the folder', { kind: 'folder', id: folder.id }],
      ['In the space', { kind: 'space', id: fx.spaceId }],
    ]);
    for (const item of page.items) {
      expect(Object.keys(item).sort()).toEqual(['archivedAt', 'archivedByActorId', 'id', 'location', 'ref', 'title']);
      expect(JSON.stringify(item)).not.toContain('Text of');
    }
  });

  it('[core:archived-docs-list] who archived it is the actor of the undo activity; without activity, the doc author', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const byUndo = (await core.createAgentDoc(grant.ctx, { title: 'Undone', location: where('space', fx.spaceId) }, key())).response;
    const byHand = (await core.createAgentDoc(grant.ctx, { title: 'Archived from outside', location: where('space', fx.spaceId) }, key())).response;
    await archiveTogether([byHand.id]);
    await endSession(core, fx.ctx, grant.sessionId);
    await core.undoAgentSession(fx.ctx, grant.sessionId, key());

    const page = await core.listArchivedDocs(fx.ctx, {});

    const authors = new Map(page.items.map((item) => [item.id, item.archivedByActorId]));
    expect(authors.get(byUndo.id)).toBe(fx.actorId);
    expect(authors.get(byHand.id)).toBe(fx.agentActorId);
  });

  it('[core:archived-docs-list] after restoring, the doc leaves the list, and archived again it comes back as the most recent', async () => {
    const doc = await newDoc('Goes and comes back');
    const other = await newDoc('Another');
    await archiveOneByOne([doc.id, other.id]);

    await core.restoreDoc(fx.ctx, doc.ref, key());
    expect(titles(await core.listArchivedDocs(fx.ctx, {}))).toEqual(['Another']);

    await archiveTogether([doc.id]);
    const page = await core.listArchivedDocs(fx.ctx, {});
    expect(titles(page)).toEqual(['Goes and comes back', 'Another']);
    expect(page.total).toBe(2);
  });

  it('[core:archived-docs-list] never shows nor counts what belongs to another workspace, and whoever is not in the context workspace does not read', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await newDoc('Outsider', where('space', other.spaceId), other);
    await archiveTogether([foreign.id]);
    const mine = await newDoc('Mine');
    await archiveTogether([mine.id]);

    expect(titles(await core.listArchivedDocs(fx.ctx, {}))).toEqual(['Mine']);
    expect((await core.listArchivedDocs(fx.ctx, {})).total).toBe(1);
    expect(titles(await core.listArchivedDocs(other.ctx, {}))).toEqual(['Outsider']);
    expect(await domainErrorOf(core.listArchivedDocs({ workspaceId: fx.workspaceId, actorId: other.actorId }, {}))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:archived-docs-search-keyset] search and paging', () => {
  it('[core:archived-docs-search-keyset] q matches the title accent- and case-insensitively, the exact ref in any case, and treats % and _ as text', async () => {
    const report = await newDoc('Monthly résumé');
    const coffee = await newDoc('Morning café');
    const upper = await newDoc('CAFÉ with milk');
    const percent = await newDoc('100% ready');
    const underscore = await newDoc('a_b');
    const plain = await newDoc('Unrelated');
    await archiveOneByOne([report.id, coffee.id, upper.id, percent.id, underscore.id, plain.id]);
    const search = (q: string) => core.listArchivedDocs(fx.ctx, { q });

    expect(titles(await search('resume'))).toEqual(['Monthly résumé']);
    expect(titles(await search('  RÉSUMÉ  '))).toEqual(['Monthly résumé']);
    expect(titles(await search('cafe'))).toEqual(['CAFÉ with milk', 'Morning café']);
    expect(titles(await search(report.ref.toLowerCase()))).toEqual(['Monthly résumé']);
    expect(titles(await search(` ${plain.ref} `))).toEqual(['Unrelated']);
    expect(titles(await search('100%'))).toEqual(['100% ready']);
    expect(titles(await search('%'))).toEqual(['100% ready']);
    expect(titles(await search('a_b'))).toEqual(['a_b']);
    expect(titles(await search('_'))).toEqual(['a_b']);
    expect(titles(await search('none of this'))).toEqual([]);
    expect(titles(await search('   '))).toHaveLength(6);
    expect(titles(await search('TASK-1'))).toEqual([]);
    expect((await search('none of this')).total).toBe(6);
    expect(await domainErrorOf(search('a\u0000b'))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'invalid_character' }] });
  });

  it('[core:archived-docs-search-keyset] paging neither repeats nor skips, even with new archivings and restores between the pages', async () => {
    const created = [];
    for (let index = 1; index <= 7; index += 1) created.push(await newDoc(`Doc ${String(index)}`));
    await archiveOneByOne(created.map((doc) => doc.id));

    const first = await core.listArchivedDocs(fx.ctx, { limit: 3 });
    expect(titles(first)).toEqual(['Doc 7', 'Doc 6', 'Doc 5']);
    expect(first.nextCursor).not.toBeNull();
    expect(first.total).toBe(7);

    const extra = await newDoc('Arrived midway');
    await archiveTogether([extra.id]);
    await core.restoreDoc(fx.ctx, created[6]?.ref ?? '', key());
    const second = await core.listArchivedDocs(fx.ctx, { limit: 3, cursor: first.nextCursor });
    const third = await core.listArchivedDocs(fx.ctx, { limit: 3, cursor: second.nextCursor });

    expect(titles(second)).toEqual(['Doc 4', 'Doc 3', 'Doc 2']);
    expect(titles(third)).toEqual(['Doc 1']);
    expect(third.nextCursor).toBeNull();
    expect(second.total).toBe(7);
    expect(titles(await core.listArchivedDocs(fx.ctx, { limit: 2 }))).toEqual(['Arrived midway', 'Doc 6']);
  });

  it('[core:archived-docs-search-keyset] docs archived at the same instant come out by descending id, without repeating or skipping between the pages', async () => {
    const batch = [];
    for (let index = 1; index <= 5; index += 1) batch.push(await newDoc(`Batch ${String(index)}`));
    await archiveTogether(batch.map((doc) => doc.id));
    const stamps = await Promise.all(batch.map((doc) => archivedAtOf(doc.id)));
    expect(new Set(stamps).size).toBe(1);

    const all = await pages(2);

    expect(all.map((page) => page.items.length)).toEqual([2, 2, 1]);
    expect(all.flatMap((page) => page.items.map((item) => item.id))).toEqual(batch.map((doc) => doc.id).sort().reverse());
  });

  it('[core:archived-docs-search-keyset] the search also pages; a cursor from another search is cursor_query_mismatch and text that is not a cursor is invalid_cursor', async () => {
    const coffees = [];
    for (let index = 1; index <= 5; index += 1) coffees.push(await newDoc(`Café ${String(index)}`));
    const report = await newDoc('Résumé');
    await archiveOneByOne([...coffees.map((doc) => doc.id), report.id]);

    const coffee = await pages(2, 'cafe');

    expect(coffee.map((page) => page.items.length)).toEqual([2, 2, 1]);
    expect(coffee.flatMap((page) => titles(page))).toEqual(['Café 5', 'Café 4', 'Café 3', 'Café 2', 'Café 1']);
    const cursor = coffee[0]?.nextCursor ?? '';
    expect(await domainErrorOf(core.listArchivedDocs(fx.ctx, { q: 'resume', cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(await domainErrorOf(core.listArchivedDocs(fx.ctx, { cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(await domainErrorOf(core.listArchivedDocs(fx.ctx, { cursor: 'this-is-not-a-cursor' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });
});
