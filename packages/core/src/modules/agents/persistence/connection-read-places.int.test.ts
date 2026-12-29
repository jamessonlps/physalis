import type { ExecutionContextInput } from '@physalis/contracts';
import { connectionPlaces } from '@physalis/db';
import { createCoreFixture, createLink, createList, createSpace, domainErrorOf, issueConnection, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { indexItem } from '../../brain/index.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

const WORD = 'Esmeralda';
const TODAY = '2026-12-18';
const key = () => randomUUID();

const w = { spaceA: '', listA: '', spaceB: '', listL: '', listM: '', spaceC: '', listC: '' };
const ids = { taskA: '', taskL: '', taskM: '', taskC: '', docA: '', docL: '', docM: '', docC: '' };
const refs = { taskA: '' };
let reader: ExecutionContextInput = { workspaceId: '', actorId: '' };

async function task(listId: string, title: string) {
  return (await core.createTask(fx.ctx, { listId, title: `${WORD} ${title}` }, key())).response;
}

async function doc(location: { kind: 'space' | 'list'; id: string }, title: string) {
  const { response } = await core.createDoc(fx.ctx, { title: `${WORD} ${title}`, location, contentMd: `Text of the ${WORD} in ${title}.` }, key());
  await indexItem(testDb.db, fx.workspaceId, response.id);
  return response;
}

type Page = { readonly items: readonly { readonly id: string }[]; readonly nextCursor: string | null };

async function pagesOf(read: (cursor: string | null) => Promise<Page>): Promise<{ readonly ids: readonly string[]; readonly more: boolean }[]> {
  const pages: { readonly ids: readonly string[]; readonly more: boolean }[] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await read(cursor);
    pages.push({ ids: page.items.map((item) => item.id), more: page.nextCursor !== null });
    cursor = page.nextCursor;
  } while (cursor !== null);
  return pages;
}

async function allPages(read: (cursor: string | null) => Promise<Page>): Promise<string[]> {
  return (await pagesOf(read)).flatMap((page) => page.ids).sort();
}

async function expectFullPages(read: (cursor: string | null) => Promise<Page>, expected: readonly string[]): Promise<void> {
  const pages = await pagesOf(read);
  expect(pages.map((page) => page.ids.length)).toEqual(expected.map(() => 1));
  expect(pages.map((page) => page.more)).toEqual(expected.map((_, index) => index < expected.length - 1));
  expect(pages.flatMap((page) => page.ids).sort()).toEqual([...expected].sort());
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
  fx = await createCoreFixture(testDb.db, 'Workspace for the connection places');
  const ws = fx.workspaceId;
  w.spaceA = fx.spaceId;
  w.listA = fx.listId;
  w.spaceB = (await createSpace(testDb.db, { workspaceId: ws, name: 'Space B', position: 'a1' })).id;
  w.listL = (await createList(testDb.db, { workspaceId: ws, spaceId: w.spaceB, name: 'List L' })).list.id;
  w.listM = (await createList(testDb.db, { workspaceId: ws, spaceId: w.spaceB, name: 'List M' })).list.id;
  w.spaceC = (await createSpace(testDb.db, { workspaceId: ws, name: 'Space C', position: 'a2' })).id;
  w.listC = (await createList(testDb.db, { workspaceId: ws, spaceId: w.spaceC, name: 'List C' })).list.id;

  const taskA = await task(w.listA, 'in the space A');
  ids.taskA = taskA.id;
  refs.taskA = taskA.ref;
  ids.taskM = (await task(w.listM, 'in the list M')).id;
  ids.taskL = (await task(w.listL, 'in the list L')).id;
  ids.taskC = (await task(w.listC, 'in the space C')).id;
  ids.docA = (await doc({ kind: 'space', id: w.spaceA }, 'Doc A')).id;
  ids.docM = (await doc({ kind: 'list', id: w.listM }, 'Doc M')).id;
  ids.docL = (await doc({ kind: 'list', id: w.listL }, 'Doc L')).id;
  ids.docC = (await doc({ kind: 'space', id: w.spaceC }, 'Doc C')).id;
  for (const to of [ids.taskL, ids.docA, ids.taskM, ids.docC]) await createLink(testDb.db, { workspaceId: ws, fromItemId: ids.taskA, toItemId: to, kind: 'mentions', category: 'extracted' });
  for (const id of [ids.taskA, ids.taskL, ids.taskM, ids.taskC]) await indexItem(testDb.db, ws, id);

  const { connection } = await issueConnection(core, fx.ctx, {
    name: 'Reading in two places',
    scopes: [],
    places: [
      { kind: 'space', id: w.spaceA },
      { kind: 'list', id: w.listL },
    ],
  });
  reader = { workspaceId: ws, actorId: connection.agent.id, tokenId: connection.id };
});

afterAll(async () => {
  await testDb.dispose();
});

const inside = () => ({ tasks: [ids.taskA, ids.taskL].sort(), docs: [ids.docA, ids.docL].sort() });

describe('[core:connection-read-places] the reads of a connection with several places', () => {
  it('[core:connection-read-places] find_tasks, list_docs and search give exactly what is inside any of the places, in full pages with the right cursor', async () => {
    await expectFullPages((cursor) => core.findTasks(reader, { today: TODAY, includeClosed: true, limit: 1, cursor }), inside().tasks);
    await expectFullPages((cursor) => core.listDocs(reader, { limit: 1, cursor }), inside().docs);
    await expectFullPages((cursor) => core.search(reader, { q: WORD, limit: 1, cursor }), [...inside().tasks, ...inside().docs]);
    expect(await allPages((cursor) => core.findTasks(fx.ctx, { today: TODAY, includeClosed: true, limit: 10, cursor }))).toEqual([ids.taskA, ids.taskL, ids.taskM, ids.taskC].sort());
  });

  it('[core:connection-read-places] the tree has the two places with their paths, and only what is under them', async () => {
    const tree = await core.listHierarchyInScope(reader);
    expect(tree.places).toEqual([
      { kind: 'space', id: w.spaceA, path: ['Test space'] },
      { kind: 'list', id: w.listL, path: ['Space B', 'List L'] },
    ]);
    const lists = tree.nodes.filter((node) => node.kind === 'list').map((node) => node.id);
    expect(lists.sort()).toEqual([w.listA, w.listL].sort());
  });

  it('[core:connection-read-places] get_context gives only the neighbors inside the places, and the limit is filled by them', async () => {
    const expanded = await core.expandContext(reader, { ref: refs.taskA, depth: 1, limit: 25 });
    expect(expanded.center.id).toBe(ids.taskA);
    expect(expanded.neighbors.map((neighbor) => neighbor.node.id).sort()).toEqual([ids.taskL, ids.docA].sort());
    const tight = await core.expandContext(reader, { ref: refs.taskA, depth: 1, limit: 2 });
    expect(tight.neighbors.map((neighbor) => neighbor.node.id).sort()).toEqual([ids.taskL, ids.docA].sort());
    expect(tight.omitted).toBe(0);
    const person = await core.expandContext(fx.ctx, { ref: refs.taskA, depth: 1, limit: 25 });
    expect(person.neighbors.map((neighbor) => neighbor.node.id).sort()).toEqual([ids.taskL, ids.docA, ids.taskM, ids.docC].sort());
    expect(await domainErrorOf(core.expandContext(reader, { ref: ids.taskM }))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:connection-read-places] the item reads: inside any place they read, outside all of them they are the not_found of one that does not exist', async () => {
    for (const id of inside().tasks) expect((await core.getTask(reader, id)).id).toBe(id);
    for (const id of inside().docs) expect((await core.getDoc(reader, id)).id).toBe(id);
    for (const id of [ids.taskM, ids.taskC, randomUUID()]) expect(await domainErrorOf(core.getTask(reader, id))).toEqual({ kind: 'not_found', resource: 'task' });
    for (const id of [ids.docM, ids.docC, randomUUID()]) expect(await domainErrorOf(core.getDoc(reader, id))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await core.listTasks(reader, { listId: w.listL })).items.map((item) => item.id)).toEqual([ids.taskL]);
    expect(await domainErrorOf(core.listTasks(reader, { listId: w.listM }))).toEqual({ kind: 'not_found', resource: 'list' });
  });

  it('[core:connection-read-places] editing the places changes what the next read reaches', async () => {
    const { connection } = await issueConnection(core, fx.ctx, { name: 'Edited Places', scopes: [], places: [{ kind: 'list', id: w.listM }] });
    const ctx = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
    expect(await allPages((cursor) => core.findTasks(ctx, { today: TODAY, limit: 10, cursor }))).toEqual([ids.taskM]);

    await core.updateConnection(fx.ctx, connection.id, { places: [{ kind: 'space', id: w.spaceC }] }, key(), new Date());

    expect(await allPages((cursor) => core.findTasks(ctx, { today: TODAY, limit: 10, cursor }))).toEqual([ids.taskC]);
    expect(await domainErrorOf(core.getTask(ctx, ids.taskM))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:connection-read-places] a connection left with no place row reads nothing: no place is never the whole workspace', async () => {
    const { connection } = await issueConnection(core, fx.ctx, { name: 'No place', scopes: [], places: [{ kind: 'space', id: w.spaceA }] });
    const ctx = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
    await testDb.db.delete(connectionPlaces).where(eq(connectionPlaces.connectionId, connection.id));

    expect(await allPages((cursor) => core.findTasks(ctx, { today: TODAY, includeClosed: true, limit: 10, cursor }))).toEqual([]);
    expect(await allPages((cursor) => core.listDocs(ctx, { limit: 10, cursor }))).toEqual([]);
    expect(await domainErrorOf(core.getTask(ctx, ids.taskA))).toEqual({ kind: 'not_found', resource: 'task' });
  });
});
