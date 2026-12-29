import type { ExecutionContextInput, ItemReferencesOutput, LinkOtherKind } from '@physalis/contracts';
import { items, lists } from '@physalis/db';
import { createCoreFixture, createFolder, createLink, createList, createSpace, domainErrorOf, issueConnection, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const key = () => randomUUID();

const w = { S: '', L0: '', F: '', LF: '', O: '', LO: '', LS: '', LL: '', AL: '' };
const tokens: Record<'workspace' | 'space' | 'list', ExecutionContextInput> = {
  workspace: { workspaceId: '', actorId: '' },
  space: { workspaceId: '', actorId: '' },
  list: { workspaceId: '', actorId: '' },
};

async function task(listId: string, title: string) {
  return (await core.createTask(fx.ctx, { listId, title }, key())).response;
}

async function doc(place: { kind: 'space' | 'folder' | 'list'; id: string }, title: string) {
  return (await core.createDoc(fx.ctx, { title, location: place }, key())).response;
}

const mention = (from: string, to: string) => createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: from, toItemId: to, kind: 'mentions', category: 'extracted' });

async function agedBy(secondsAgo: number, ...ids: string[]): Promise<void> {
  await testDb.db
    .update(items)
    .set({ updatedAt: sql`now() - make_interval(secs => ${secondsAgo})` })
    .where(and(eq(items.workspaceId, fx.workspaceId), inArray(items.id, ids)));
}

async function allPages(read: (cursor: string | undefined) => Promise<ItemReferencesOutput>): Promise<{ ids: string[]; totals: number[]; pages: number }> {
  const ids: string[] = [];
  const totals: number[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const page = await read(cursor);
    pages += 1;
    ids.push(...page.items.map((reference) => reference.item.id));
    totals.push(page.total);
    if (page.nextCursor === null) return { ids, totals, pages };
    cursor = page.nextCursor;
  }
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  fx = await createCoreFixture(testDb.db, 'References workspace');
  const ws = fx.workspaceId;
  w.S = fx.spaceId;
  w.L0 = fx.listId;
  w.F = (await createFolder(testDb.db, { workspaceId: ws, spaceId: w.S, name: 'Folder' })).id;
  w.LF = (await createList(testDb.db, { workspaceId: ws, spaceId: w.S, folderId: w.F, name: 'Folder list' })).list.id;
  w.O = (await createSpace(testDb.db, { workspaceId: ws, name: 'Another space', position: 'a1' })).id;
  w.LO = (await createList(testDb.db, { workspaceId: ws, spaceId: w.O, name: 'Outside list' })).list.id;
  w.LS = (await createSpace(testDb.db, { workspaceId: ws, name: 'Local only space', position: 'a2' })).id;
  w.LL = (await createList(testDb.db, { workspaceId: ws, spaceId: w.LS, name: 'Local only list' })).list.id;
  w.AL = (await createList(testDb.db, { workspaceId: ws, spaceId: w.S, name: 'Archived list' })).list.id;
  const roots = { workspace: { kind: 'workspace' }, space: { kind: 'space', id: w.S }, list: { kind: 'list', id: w.L0 } } as const;
  for (const name of ['workspace', 'space', 'list'] as const) {
    const { connection } = await issueConnection(core, fx.ctx, { name: `References ${name}`, scopes: [], places: [roots[name]] });
    tokens[name] = { workspaceId: ws, actorId: connection.agent.id, tokenId: connection.id };
  }
  await core.setSpaceAiPolicy(fx.ctx, w.LS, { aiPolicy: 'local_only' }, key());
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[core:item-references-read] the references of a task and of a doc', () => {
  it('[core:item-references-read] the three origins joined in one end; the linked doc without text is only linked; the link between tasks stays out', async () => {
    const center = await task(w.L0, 'Center');
    const [all, cited, citing, linkedOnly] = [
      await doc({ kind: 'space', id: w.S }, 'All'),
      await doc({ kind: 'space', id: w.S }, 'Only cited'),
      await doc({ kind: 'list', id: w.L0 }, 'Cites the center'),
      await doc({ kind: 'folder', id: w.F }, 'Only linked'),
    ];
    const [mentionedTask, relatedTask] = [await task(w.L0, 'Task cited'), await task(w.L0, 'Task related')];
    const allLink = (await core.createTaskDocLink(fx.ctx, center.id, { docId: all.id }, key())).response;
    const onlyLink = (await core.createTaskDocLink(fx.ctx, center.id, { docId: linkedOnly.id }, key())).response;
    await mention(center.id, all.id);
    await mention(all.id, center.id);
    await mention(center.id, cited.id);
    await mention(citing.id, center.id);
    await mention(center.id, mentionedTask.id);
    await core.createTaskLink(fx.ctx, center.id, { relation: 'related', otherTaskId: relatedTask.id }, key());
    await agedBy(10, all.id);
    await agedBy(20, linkedOnly.id);
    await agedBy(30, cited.id);
    await agedBy(40, citing.id);
    await agedBy(50, mentionedTask.id);

    const page = await core.listItemReferences(fx.ctx, center.ref, {});

    expect(page).toEqual({
      itemId: center.id,
      items: [
        { item: { kind: 'doc', id: all.id, ref: all.ref, title: 'All', location: { kind: 'space', id: w.S } }, origins: ['linked', 'mentions', 'mentioned_by'], linkId: allLink.id },
        { item: { kind: 'doc', id: linkedOnly.id, ref: linkedOnly.ref, title: 'Only linked', location: { kind: 'folder', id: w.F } }, origins: ['linked'], linkId: onlyLink.id },
        { item: { kind: 'doc', id: cited.id, ref: cited.ref, title: 'Only cited', location: { kind: 'space', id: w.S } }, origins: ['mentions'], linkId: null },
        { item: { kind: 'doc', id: citing.id, ref: citing.ref, title: 'Cites the center', location: { kind: 'list', id: w.L0 } }, origins: ['mentioned_by'], linkId: null },
        {
          item: { kind: 'task', id: mentionedTask.id, ref: mentionedTask.ref, title: 'Task cited', listId: w.L0, statusId: fx.statusIds.notStarted, statusGroup: 'not_started' },
          origins: ['mentions'],
          linkId: null,
        },
      ],
      total: 5,
      nextCursor: null,
    });
    expect((await core.listTaskDocs(fx.ctx, center.id, {})).items.map((reference) => reference.item.id)).toEqual([all.id, linkedOnly.id, cited.id, citing.id]);
    expect((await core.listItemReferences(fx.ctx, center.id, { kind: 'task' })).items.map((reference) => reference.item.id)).toEqual([mentionedTask.id]);
    const fromDoc = await core.listDocReferences(fx.ctx, all.ref, {});
    expect(fromDoc.items.map((reference) => [reference.item.kind, reference.item.id, reference.origins, reference.linkId])).toEqual([['task', center.id, ['linked', 'mentions', 'mentioned_by'], allLink.id]]);
    expect((await core.listDocReferences(fx.ctx, all.id, { kind: 'doc' })).items).toEqual([]);
    expect((await core.listItemReferences(fx.ctx, citing.id, {})).items.map((reference) => [reference.item.id, reference.origins])).toEqual([[center.id, ['mentions']]]);
  });

  it('[core:item-references-read] an archived, deleted or invisible other end is out; the center archived, deleted, missing or of another workspace is not_found', async () => {
    const center = await task(w.L0, 'Center with hidden ends');
    const [visible, archived, trashed] = [await doc({ kind: 'space', id: w.S }, 'Visible'), await doc({ kind: 'space', id: w.S }, 'Archived'), await doc({ kind: 'space', id: w.S }, 'In Trash')];
    const trashedTask = await task(w.L0, 'Task in Trash');
    const inArchivedList = await task(w.AL, 'In the list archived');
    for (const other of [visible, archived, trashed, trashedTask, inArchivedList]) await mention(center.id, other.id);
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, trashed.id, key());
    await core.deleteTask(fx.ctx, trashedTask.id, { expectedRevision: trashedTask.revision }, key());
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(and(eq(lists.workspaceId, fx.workspaceId), eq(lists.id, w.AL)));

    const page = await core.listItemReferences(fx.ctx, center.id, {});
    expect(page.items.map((reference) => reference.item.id)).toEqual([visible.id]);
    expect(page.total).toBe(1);

    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = (await core.createTask(stranger.ctx, { listId: stranger.listId, title: 'From outside' }, key())).response;
    const archivedCenter = await task(w.L0, 'Center archived');
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedCenter.id, expectedRevision: archivedCenter.revision }] }, key());
    for (const locator of [randomUUID(), foreign.id, archivedCenter.id, trashedTask.id, 'TASK-99999']) {
      expect(await domainErrorOf(core.listItemReferences(fx.ctx, locator, {})), locator).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await domainErrorOf(core.listItemReferences(fx.ctx, 'DOC-99999', {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.listDocReferences(fx.ctx, archived.ref, {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.listTaskDocs(fx.ctx, visible.id, {}))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listDocReferences(fx.ctx, center.id, {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.listTaskDocs(fx.ctx, visible.ref, {}))).toEqual({ kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] });
  });

  it('[core:item-references-read] the order (linked, newest, id) and the keyset by pages, with the total and the cursor bound to the center and the kind', async () => {
    const center = await task(w.L0, 'Center paged');
    const ends = [];
    for (let index = 0; index < 7; index += 1) ends.push(await doc({ kind: 'space', id: w.S }, `End ${String(index)}`));
    for (const end of ends) await mention(end.id, center.id);
    const linked = ends[6];
    if (linked === undefined) throw new Error('no end');
    await core.createTaskDocLink(fx.ctx, center.id, { docId: linked.id }, key());
    const [e0, e1, e2, e3, e4, e5] = ends.map((end) => end.id);
    if (e0 === undefined || e1 === undefined || e2 === undefined || e3 === undefined || e4 === undefined || e5 === undefined) throw new Error('no ends');
    await agedBy(5, e0);
    await agedBy(10, e1, e2);
    await agedBy(20, e3);
    await agedBy(30, e4, e5);
    await agedBy(90, linked.id);
    const byId = (pair: string[]) => [...pair].sort();
    const expectedTail = [e0, ...byId([e1, e2]), e3, ...byId([e4, e5])].map((id) => ({ id }));

    const read = await allPages((cursor) => core.listTaskDocs(fx.ctx, center.id, { limit: 2, ...(cursor === undefined ? {} : { cursor }) }));

    expect(read.ids).toEqual([linked.id, ...expectedTail.map((end) => end.id)]);
    expect(read.pages).toBe(4);
    expect(read.totals).toEqual([7, 7, 7, 7]);
    const first = await core.listTaskDocs(fx.ctx, center.id, { limit: 2 });
    const cursor = first.nextCursor ?? '';
    const other = await task(w.L0, 'Another center');
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
    expect(await domainErrorOf(core.listTaskDocs(fx.ctx, other.id, { cursor }))).toEqual(mismatch);
    expect(await domainErrorOf(core.listItemReferences(fx.ctx, center.id, { cursor }))).toEqual(mismatch);
    expect((await core.listItemReferences(fx.ctx, center.id, { kind: 'doc', cursor, limit: 2 })).items.map((reference) => reference.item.id)).toEqual(read.ids.slice(2, 4));
  });
});

describe('[core:item-references-scope] the reader scope in the SQL, before the limit', () => {
  it('[core:item-references-scope] the ends out of reach neither show nor take a place in the page, the total or the cursor; the center out of reach is the not_found of a missing one', async () => {
    const center = await task(w.L0, 'Center with scope');
    const near = [await task(w.L0, 'Near 1'), await doc({ kind: 'list', id: w.L0 }, 'Near 2'), await task(w.L0, 'Near 3')];
    const inFolder = await doc({ kind: 'folder', id: w.F }, 'In the folder');
    const outside = [await task(w.LO, 'Outside 1'), await doc({ kind: 'space', id: w.O }, 'Outside 2'), await task(w.LO, 'Outside 3')];
    const localOnly = [await task(w.LL, 'Local only 1'), await doc({ kind: 'space', id: w.LS }, 'Local only 2'), await task(w.LL, 'Local only 3')];
    for (const end of [...near, inFolder, ...outside, ...localOnly]) await mention(center.id, end.id);
    await agedBy(100, ...near.map((end) => end.id), inFolder.id);
    const ids = (ends: readonly { id: string }[]) => ends.map((end) => end.id).sort();
    const read = async (ctx: ExecutionContextInput, kind?: LinkOtherKind) =>
      allPages((cursor) => core.listItemReferences(ctx, center.id, { limit: 2, ...(kind === undefined ? {} : { kind }), ...(cursor === undefined ? {} : { cursor }) }));

    const byList = await read(tokens.list);
    expect([...byList.ids].sort()).toEqual(ids(near));
    expect(byList.totals.every((total) => total === 3)).toBe(true);
    expect(byList.pages).toBe(2);
    const bySpace = await read(tokens.space);
    expect([...bySpace.ids].sort()).toEqual(ids([...near, inFolder]));
    expect(bySpace.totals.every((total) => total === 4)).toBe(true);
    const byWorkspace = await read(tokens.workspace);
    expect([...byWorkspace.ids].sort()).toEqual(ids([...near, inFolder, ...outside]));
    expect(byWorkspace.totals.every((total) => total === 7)).toBe(true);
    const person = await read(fx.ctx);
    expect([...person.ids].sort()).toEqual(ids([...near, inFolder, ...outside, ...localOnly]));
    expect(person.totals.every((total) => total === 10)).toBe(true);
    expect([...(await read(tokens.list, 'doc')).ids]).toEqual([near[1]?.id]);

    const missing = await domainErrorOf(core.listItemReferences(tokens.list, randomUUID(), {}));
    for (const centerOut of [outside[0], localOnly[0]]) {
      expect(await domainErrorOf(core.listItemReferences(tokens.list, centerOut?.id ?? '', {}))).toEqual(missing);
    }
    expect(await domainErrorOf(core.listItemReferences(tokens.workspace, localOnly[0]?.ref ?? '', {}))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listDocReferences(tokens.space, outside[1]?.ref ?? '', {}))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.listItemReferences(fx.ctx, localOnly[0]?.id ?? '', {})).items.map((reference) => [reference.item.id, reference.origins])).toEqual([[center.id, ['mentioned_by']]]);
  });
});

describe('[core:mention-candidates] the candidates of a mention', () => {
  it('[core:mention-candidates] the title without case nor accent, the exact ref, the newest first, archived and deleted out', async () => {
    const minutes = await doc({ kind: 'space', id: w.S }, 'Minutes of the Café in March');
    const older = await doc({ kind: 'space', id: w.S }, 'old café');
    const taskMatch = await task(w.L0, 'Prepare CAFÉ');
    const archived = await doc({ kind: 'space', id: w.S }, 'Archived café');
    const trashed = await task(w.L0, 'Deleted café');
    const percent = await doc({ kind: 'space', id: w.S }, 'Goal of 50% of the month');
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteTask(fx.ctx, trashed.id, { expectedRevision: trashed.revision }, key());
    await agedBy(500, older.id);

    const found = await core.listMentionCandidates(fx.ctx, { q: 'cafe' });
    expect(found.items.map((item) => item.id)).toEqual([taskMatch.id, minutes.id, older.id]);
    expect(found.items[0]).toEqual({ kind: 'task', id: taskMatch.id, ref: taskMatch.ref, title: 'Prepare CAFÉ', listId: w.L0, statusId: fx.statusIds.notStarted, statusGroup: 'not_started' });
    expect(found.items[1]).toEqual({ kind: 'doc', id: minutes.id, ref: minutes.ref, title: 'Minutes of the Café in March', location: { kind: 'space', id: w.S } });
    expect((await core.listMentionCandidates(fx.ctx, { q: 'cafe', kinds: ['doc'] })).items.map((item) => item.id)).toEqual([minutes.id, older.id]);
    expect((await core.listMentionCandidates(fx.ctx, { q: minutes.ref.toLowerCase() })).items.map((item) => item.id)).toEqual([minutes.id]);
    expect((await core.listMentionCandidates(fx.ctx, { q: taskMatch.ref })).items.map((item) => item.id)).toEqual([taskMatch.id]);
    expect((await core.listMentionCandidates(fx.ctx, { q: '50%' })).items.map((item) => item.id)).toEqual([percent.id]);
    expect((await core.listMentionCandidates(fx.ctx, { q: '%' })).items.map((item) => item.id)).toEqual([percent.id]);
  });

  it('[core:mention-candidates] up to the limit per kind; without q only the newest docs', async () => {
    const word = `Batch${randomUUID().slice(0, 6)}`;
    for (let index = 0; index < 21; index += 1) await doc({ kind: 'space', id: w.S }, `${word} doc ${String(index)}`);
    for (let index = 0; index < 3; index += 1) await task(w.L0, `${word} task ${String(index)}`);

    const capped = await core.listMentionCandidates(fx.ctx, { q: word });
    expect(capped.items.filter((item) => item.kind === 'doc')).toHaveLength(20);
    expect(capped.items.filter((item) => item.kind === 'task')).toHaveLength(3);
    expect((await core.listMentionCandidates(fx.ctx, { q: word, limit: 2 })).items.map((item) => item.kind).sort()).toEqual(['doc', 'doc', 'task', 'task']);
    const noTerm = await core.listMentionCandidates(fx.ctx, { limit: 5 });
    expect(noTerm.items).toHaveLength(5);
    expect(noTerm.items.every((item) => item.kind === 'doc')).toBe(true);
    expect(noTerm.items.map((item) => item.title)).toEqual([20, 19, 18, 17, 16].map((index) => `${word} doc ${String(index)}`));
    expect((await core.listMentionCandidates(fx.ctx, { kinds: ['task'] })).items).toEqual([]);
    const inFolder = await doc({ kind: 'folder', id: w.F }, `${word} in the folder`);
    const inList = await doc({ kind: 'list', id: w.L0 }, `${word} in the list`);
    const located = (await core.listMentionCandidates(fx.ctx, { q: `${word} in`, kinds: ['doc'] })).items;
    expect(located.map((item) => (item.kind === 'doc' ? [item.id, item.location] : null))).toEqual([
      [inList.id, { kind: 'list', id: w.L0 }],
      [inFolder.id, { kind: 'folder', id: w.F }],
    ]);
  });

  it('[core:mention-candidates] the scope of the reader: a token sees only its root and never "Local only"; the person sees everything', async () => {
    const word = `Scope${randomUUID().slice(0, 6)}`;
    const inList = await task(w.L0, `${word} in the list`);
    const inOther = await doc({ kind: 'space', id: w.O }, `${word} outside`);
    const local = await doc({ kind: 'space', id: w.LS }, `${word} local only`);
    const sortedIds = async (ctx: ExecutionContextInput) => (await core.listMentionCandidates(ctx, { q: word })).items.map((item) => item.id).sort();

    expect(await sortedIds(tokens.list)).toEqual([inList.id]);
    expect(await sortedIds(tokens.workspace)).toEqual([inList.id, inOther.id].sort());
    expect(await sortedIds(fx.ctx)).toEqual([inList.id, inOther.id, local.id].sort());
  });
});
