import { AgentRoot, type AgentRootInput, type DocLocation, type ExecutionContextInput, type SearchInput } from '@physalis/contracts';
import { folders, lists } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createLink,
  createList,
  createSpace,
  domainErrorOf,
  issueConnection,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { indexItem } from '../../brain/index.ts';

const WORD = 'Chimera';
const TODAY = '2026-11-23';
const PAGE = 50;

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

const key = () => randomUUID();

interface Placed {
  readonly id: string;
  readonly ref: string;
  readonly kind: 'task' | 'doc';
  readonly place: string;
  readonly word: boolean;
  readonly base: boolean;
}
const placed: Placed[] = [];

const w = { S: '', L0: '', F: '', LF: '', AF: '', LAF: '', AL: '', O: '', LO: '', LS: '', LL: '' };
const kindOf: Record<string, DocLocation['kind']> = {};

const centers = { hub: { id: '', ref: '' }, chain: { id: '', ref: '' } };
const chain = { bridgeL0: '', beyondA: '', bridgeLL: '', beyondB: '', bridgeAL: '', beyondC: '', archivedRef: '' };

type RootName = 'workspace' | 'space' | 'folder' | 'list';
const ROOT_NAMES: readonly RootName[] = ['workspace', 'space', 'folder', 'list'];

const tokens: Record<RootName, ExecutionContextInput> = {
  workspace: { workspaceId: '', actorId: '' },
  space: { workspaceId: '', actorId: '' },
  folder: { workspaceId: '', actorId: '' },
  list: { workspaceId: '', actorId: '' },
};
const roots: Record<RootName, AgentRootInput> = { workspace: { kind: 'workspace' }, space: { kind: 'workspace' }, folder: { kind: 'workspace' }, list: { kind: 'workspace' } };
let otherAgentToken = '';
let readerId = '';

function admitted(name: RootName | 'person'): { readonly lists: ReadonlySet<string>; readonly places: ReadonlySet<string> } {
  switch (name) {
    case 'workspace':
      return { lists: new Set([w.L0, w.LF, w.LO]), places: new Set([w.S, w.F, w.LF, w.L0, w.O, w.LO]) };
    case 'space':
      return { lists: new Set([w.L0, w.LF]), places: new Set([w.S, w.F, w.LF, w.L0]) };
    case 'folder':
      return { lists: new Set([w.LF]), places: new Set([w.F, w.LF]) };
    case 'list':
      return { lists: new Set([w.LF]), places: new Set([w.LF]) };
    case 'person':
      return { lists: new Set([w.L0, w.LF, w.LO, w.LL]), places: new Set([w.S, w.F, w.LF, w.L0, w.O, w.LO, w.LS, w.LL]) };
  }
}

const allLists = () => [w.L0, w.LF, w.LAF, w.AL, w.LO, w.LL];
const allPlaces = () => [w.S, w.F, w.LF, w.L0, w.AF, w.LAF, w.AL, w.O, w.LO, w.LS, w.LL];
const sorted = (values: Iterable<string>): string[] => [...values].sort();
const idsOf = (items: readonly Placed[]): string[] => sorted(items.map((item) => item.id));
const inPlace = (rules: ReturnType<typeof admitted>) => (item: Placed) => (item.kind === 'task' ? rules.lists.has(item.place) : rules.places.has(item.place));

async function task(listId: string, title: string, options: { word?: boolean; base?: boolean; heavy?: boolean } = {}) {
  const word = options.word ?? true;
  const heavy = options.heavy === true;
  const fullTitle = word ? `${heavy ? `${WORD} ${WORD} ` : ''}${WORD} ${title}` : title;
  const { response } = await core.createTask(fx.ctx, { listId, title: fullTitle, descriptionMd: heavy ? `${WORD} ${WORD} ${WORD}` : '' }, key());
  placed.push({ id: response.id, ref: response.ref, kind: 'task', place: listId, word, base: options.base === true });
  return response;
}

async function doc(place: string, title: string, options: { word?: boolean; base?: boolean; heavy?: boolean } = {}) {
  const word = options.word ?? true;
  const kind = kindOf[place];
  if (kind === undefined) throw new Error('a doc needs a known place');
  const contentMd = word ? `Text of the ${WORD}${options.heavy === true ? ` ${WORD} ${WORD}` : ''} in ${title}.` : `Text of ${title}.`;
  const { response } = await core.createDoc(fx.ctx, { title: word ? `${WORD} ${title}` : title, location: { kind, id: place }, contentMd }, key());
  await indexItem(testDb.db, fx.workspaceId, response.id);
  placed.push({ id: response.id, ref: response.ref, kind: 'doc', place, word, base: options.base === true });
  return response;
}

async function allPages(read: (cursor: string | null) => Promise<{ readonly items: readonly { readonly id: string }[]; readonly nextCursor: string | null }>): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: { readonly items: readonly { readonly id: string }[]; readonly nextCursor: string | null } = await read(cursor);
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return seen;
}

const findAll = (ctx: ExecutionContextInput) => allPages((cursor) => core.findTasks(ctx, { today: TODAY, includeClosed: true, limit: PAGE, cursor }));
const docsAll = (ctx: ExecutionContextInput) => allPages((cursor) => core.listDocs(ctx, { limit: PAGE, cursor }));
const searchAll = (ctx: ExecutionContextInput, input: Partial<SearchInput> = {}) => allPages((cursor) => core.search(ctx, { q: WORD, limit: PAGE, cursor, ...input }));
const treeOf = async (ctx: ExecutionContextInput) => (await core.listHierarchyInScope(ctx)).nodes.map((node) => node.id);
async function contextOf(ctx: ExecutionContextInput, ref: string, depth: 1 | 2 = 1): Promise<string[]> {
  const expanded = await core.expandContext(ctx, { ref, depth, limit: 25 });
  return [expanded.center.id, ...expanded.neighbors.map((neighbor) => neighbor.node.id)];
}

function locationFilter(place: string): { spaceId: string } | { folderId: string } | { listId: string } {
  const kind = kindOf[place];
  if (kind === 'space') return { spaceId: place };
  if (kind === 'folder') return { folderId: place };
  return { listId: place };
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Workspace for the token scope in collections');
  const ws = fx.workspaceId;
  w.S = fx.spaceId;
  w.L0 = fx.listId;
  w.F = (await createFolder(testDb.db, { workspaceId: ws, spaceId: w.S, name: 'Folder' })).id;
  w.LF = (await createList(testDb.db, { workspaceId: ws, spaceId: w.S, folderId: w.F, name: 'Folder list' })).list.id;
  w.AF = (await createFolder(testDb.db, { workspaceId: ws, spaceId: w.S, name: 'Archived folder' })).id;
  w.LAF = (await createList(testDb.db, { workspaceId: ws, spaceId: w.S, folderId: w.AF, name: 'List in the archived folder' })).list.id;
  w.AL = (await createList(testDb.db, { workspaceId: ws, spaceId: w.S, name: 'Archived list' })).list.id;
  w.O = (await createSpace(testDb.db, { workspaceId: ws, name: 'Another space', position: 'a1' })).id;
  w.LO = (await createList(testDb.db, { workspaceId: ws, spaceId: w.O, name: 'Outside list' })).list.id;
  w.LS = (await createSpace(testDb.db, { workspaceId: ws, name: 'Local only space', position: 'a2' })).id;
  w.LL = (await createList(testDb.db, { workspaceId: ws, spaceId: w.LS, name: 'Local only list' })).list.id;
  for (const id of [w.S, w.O, w.LS]) kindOf[id] = 'space';
  for (const id of [w.F, w.AF]) kindOf[id] = 'folder';
  for (const id of allLists()) kindOf[id] = 'list';

  const hub = await task(w.LF, 'center');
  centers.hub = { id: hub.id, ref: hub.ref };
  for (const [listId, title] of [
    [w.L0, 'in the list, direct'],
    [w.L0, 'another in the list, direct'],
    [w.LF, 'in the list of the folder'],
    [w.LAF, 'in the archived folder'],
    [w.AL, 'in the list that is archived'],
    [w.LO, 'in the other space'],
    [w.LL, 'in Local only'],
  ] as const) {
    await task(listId, title, { base: true });
  }
  for (const place of allPlaces()) await doc(place, `doc in ${place.slice(-4)}`, { base: true });
  for (const item of placed.filter((candidate) => candidate.base)) {
    await createLink(testDb.db, { workspaceId: ws, fromItemId: hub.id, toItemId: item.id, kind: 'mentions', category: 'extracted' });
  }

  const chainCenter = await task(w.LF, 'Center of the chain', { word: false });
  centers.chain = { id: chainCenter.id, ref: chainCenter.ref };
  for (const [bridgeList, bridgeName, beyondName] of [
    [w.L0, 'bridgeL0', 'beyondA'],
    [w.LL, 'bridgeLL', 'beyondB'],
    [w.AL, 'bridgeAL', 'beyondC'],
  ] as const) {
    const bridge = await task(bridgeList, `Bridge ${bridgeName}`, { word: false });
    const beyond = await task(w.LF, `Beyond ${beyondName}`, { word: false });
    chain[bridgeName] = bridge.id;
    chain[beyondName] = beyond.id;
    if (bridgeName === 'bridgeAL') chain.archivedRef = bridge.ref;
    await createLink(testDb.db, { workspaceId: ws, fromItemId: chainCenter.id, toItemId: bridge.id, kind: 'mentions', category: 'extracted' });
    await createLink(testDb.db, { workspaceId: ws, fromItemId: bridge.id, toItemId: beyond.id, kind: 'mentions', category: 'extracted' });
  }

  for (let index = 0; index < 6; index += 1) await task(w.LO, `from outside ${String(index)}`, { heavy: true });
  for (let index = 0; index < 5; index += 1) await doc(w.O, `Outside doc ${String(index)}`, { heavy: true });

  readerId = (await createAgentActor(testDb.db, { workspaceId: ws, name: 'Agent reader of collections' })).id;
  roots.space = { kind: 'space', id: w.S };
  roots.folder = { kind: 'folder', id: w.F };
  roots.list = { kind: 'list', id: w.LF };
  for (const name of ROOT_NAMES) {
    const { connection } = await issueConnection(core, fx.ctx, { name: `Collections ${name}`, scopes: [], places: [roots[name]] });
    tokens[name] = { workspaceId: ws, actorId: connection.agent.id, tokenId: connection.id };
  }
  otherAgentToken = (await issueConnection(core, fx.ctx, { name: 'Of the other one agent', scopes: [], places: [{ kind: 'workspace' }] })).connection.id;

  await core.setSpaceAiPolicy(fx.ctx, w.LS, { aiPolicy: 'local_only' }, key());
  await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(and(eq(folders.workspaceId, ws), eq(folders.id, w.AF)));
  await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(and(eq(lists.workspaceId, ws), eq(lists.id, w.AL)));
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[core:token-scope-collections] the collection and graph reads apply the token scope of the context', () => {
  it('[core:token-scope-collections] (a) for each root, the five reads give exactly what the three rules admit, with "Local only" hidden', async () => {
    for (const name of ROOT_NAMES) {
      const token = tokens[name];
      const rules = admitted(name);
      const visible = placed.filter(inPlace(rules));
      expect(sorted(await findAll(token)), name).toEqual(idsOf(visible.filter((item) => item.kind === 'task')));
      expect(sorted(await docsAll(token)), name).toEqual(idsOf(visible.filter((item) => item.kind === 'doc')));
      expect(sorted(await searchAll(token)), name).toEqual(idsOf(visible.filter((item) => item.word)));
      expect(sorted(await treeOf(token)), name).toEqual(sorted(rules.places));
      expect(sorted(await contextOf(token, centers.hub.ref)), name).toEqual(sorted([centers.hub.id, ...idsOf(visible.filter((item) => item.base))]));
    }
    expect(admitted('workspace').lists.has(w.LO)).toBe(true);
    expect((await findAll(tokens.workspace)).length).toBeGreaterThan((await findAll(tokens.space)).length);
  });

  it('[core:token-scope-collections] (b) the list of find_tasks, the location of list_docs and the center of get_context outside the root are the same error as one that does not exist', async () => {
    const missingList = await domainErrorOf(core.findTasks(tokens.list, { today: TODAY, listIds: [randomUUID()] }));
    expect(missingList).toEqual({ kind: 'not_found', resource: 'list' });
    for (const name of ROOT_NAMES) {
      const token = tokens[name];
      const rules = admitted(name);
      for (const listId of allLists().filter((id) => !rules.lists.has(id))) {
        const outside = await domainErrorOf(core.findTasks(token, { today: TODAY, listIds: [listId] }));
        expect(outside, `${name} ${listId}`).toEqual(await domainErrorOf(core.findTasks(token, { today: TODAY, listIds: [randomUUID()] })));
      }
      for (const place of allPlaces().filter((id) => !rules.places.has(id))) {
        const outside = await domainErrorOf(core.listDocs(token, locationFilter(place)));
        const missing = await domainErrorOf(core.listDocs(token, locationFilter(randomUUIDLike(place))));
        expect(outside, `${name} ${place}`).toEqual(missing);
        expect(missing).toEqual({ kind: 'not_found', resource: kindOf[place] });
      }
      for (const item of placed.filter((candidate) => candidate.base && !inPlace(rules)(candidate))) {
        const missing = item.kind === 'task' ? 'TASK-999999' : 'DOC-999999';
        expect(await domainErrorOf(core.expandContext(token, { ref: item.ref })), `${name} ${item.ref}`).toEqual(await domainErrorOf(core.expandContext(token, { ref: missing })));
      }
    }
  });

  it('[core:token-scope-collections] (c) with more items outside the root first in the order than the limit, the first page is full and the cursor skips nothing', async () => {
    const token = tokens.space;
    const rules = admitted('space');
    const visible = placed.filter(inPlace(rules));
    const firstTasks = await core.findTasks(token, { today: TODAY, includeClosed: true, sort: 'created', limit: 2 });
    expect(firstTasks.items).toHaveLength(2);
    expect(firstTasks.nextCursor).not.toBeNull();
    const tasks = await allPages((cursor) => core.findTasks(token, { today: TODAY, includeClosed: true, sort: 'created', limit: 2, cursor }));
    expect(tasks).toHaveLength(new Set(tasks).size);
    expect(sorted(tasks)).toEqual(idsOf(visible.filter((item) => item.kind === 'task')));

    const firstDocs = await core.listDocs(token, { limit: 2 });
    expect(firstDocs.items).toHaveLength(2);
    const docs = await allPages((cursor) => core.listDocs(token, { limit: 2, cursor }));
    expect(docs).toHaveLength(new Set(docs).size);
    expect(sorted(docs)).toEqual(idsOf(visible.filter((item) => item.kind === 'doc')));

    const outside = new Set(placed.filter((item) => item.place === w.LO || item.place === w.O).map((item) => item.id));
    expect((await core.findTasks(fx.ctx, { today: TODAY, includeClosed: true, sort: 'created', limit: 2 })).items.every((item) => outside.has(item.id))).toBe(true);
    expect((await core.listDocs(fx.ctx, { limit: 2 })).items.every((item) => outside.has(item.id))).toBe(true);
    expect((await core.search(fx.ctx, { q: WORD, limit: 2 })).items.every((item) => outside.has(item.id))).toBe(true);

    const firstHits = await core.search(token, { q: WORD, limit: 2 });
    expect(firstHits.items).toHaveLength(2);
    const hits = await allPages((cursor) => core.search(token, { q: WORD, limit: 2, cursor }));
    expect(hits).toHaveLength(new Set(hits).size);
    expect(sorted(hits)).toEqual(idsOf(visible.filter((item) => item.word)));
  });

  it('[core:token-scope-collections] (d) a tokenId that is not this agent\'s is forbidden in the five reads', async () => {
    const strangers: ExecutionContextInput[] = [
      { workspaceId: fx.workspaceId, actorId: readerId, tokenId: randomUUID() },
      { workspaceId: fx.workspaceId, actorId: readerId, tokenId: otherAgentToken },
    ];
    for (const stranger of strangers) {
      const forbidden = { kind: 'forbidden' };
      expect(await domainErrorOf(core.search(stranger, { q: WORD }))).toEqual(forbidden);
      expect(await domainErrorOf(core.findTasks(stranger, { today: TODAY }))).toEqual(forbidden);
      expect(await domainErrorOf(core.listDocs(stranger, {}))).toEqual(forbidden);
      expect(await domainErrorOf(core.listHierarchyInScope(stranger))).toEqual(forbidden);
      expect(await domainErrorOf(core.expandContext(stranger, { ref: centers.hub.ref }))).toEqual(forbidden);
    }
  });

  it('[core:token-scope-collections] (e) a list or a location id in upper case reads the same as in lower case, inside and outside the root', async () => {
    const token = tokens.space;
    const upper = (id: string) => id.toUpperCase();
    for (const listId of [w.LF, w.L0]) {
      expect(sorted(await allPages((cursor) => core.findTasks(token, { today: TODAY, listIds: [upper(listId)], cursor })))).toEqual(
        sorted(await allPages((cursor) => core.findTasks(token, { today: TODAY, listIds: [listId], cursor }))),
      );
      expect(sorted(await searchAll(token, { listIds: [upper(listId)] }))).toEqual(sorted(await searchAll(token, { listIds: [listId] })));
    }
    expect((await core.findTasks(token, { today: TODAY, listIds: [upper(w.LF)] })).total).toBeGreaterThan(0);
    for (const listId of [w.LO, w.LL, w.AL]) {
      expect(await domainErrorOf(core.findTasks(token, { today: TODAY, listIds: [upper(listId)] }))).toEqual(await domainErrorOf(core.findTasks(token, { today: TODAY, listIds: [listId] })));
    }
    for (const place of [w.S, w.F, w.LF]) {
      const filter = locationFilter(place);
      const upperFilter = Object.fromEntries(Object.entries(filter).map(([name, id]) => [name, upper(id)]));
      expect(sorted(await allPages((cursor) => core.listDocs(token, { ...upperFilter, cursor })))).toEqual(sorted(await allPages((cursor) => core.listDocs(token, { ...filter, cursor }))));
    }
    for (const place of [w.O, w.LS, w.AF]) {
      const filter = locationFilter(place);
      const upperFilter = Object.fromEntries(Object.entries(filter).map(([name, id]) => [name, upper(id)]));
      expect(await domainErrorOf(core.listDocs(token, upperFilter))).toEqual(await domainErrorOf(core.listDocs(token, filter)));
    }
  });

  it('[core:token-scope-collections] (f) with no token, search and listDocs answer as before (no scope), and findTasks, listHierarchyInScope and expandContext with the person\'s scope', async () => {
    expect(sorted(await searchAll(fx.ctx))).toEqual(idsOf(placed.filter((item) => item.word)));
    expect(sorted(await docsAll(fx.ctx))).toEqual(idsOf(placed.filter((item) => item.kind === 'doc')));
    const rules = admitted('person');
    const visible = placed.filter(inPlace(rules));
    expect(sorted(await findAll(fx.ctx))).toEqual(idsOf(visible.filter((item) => item.kind === 'task')));
    expect(sorted(await treeOf(fx.ctx))).toEqual(sorted(rules.places));
    expect((await core.listHierarchyInScope(fx.ctx)).places).toEqual([{ kind: 'workspace', path: [] }]);
    expect(sorted(await contextOf(fx.ctx, centers.hub.ref))).toEqual(sorted([centers.hub.id, ...idsOf(visible.filter((item) => item.base))]));
    expect(await domainErrorOf(core.expandContext(fx.ctx, { ref: chain.archivedRef }))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:token-scope-collections] (g) a findTasks cursor made for one token is not valid for a token of another root', async () => {
    const first = await core.findTasks(tokens.space, { today: TODAY, includeClosed: true, limit: 1 });
    const cursor = first.nextCursor;
    expect(cursor).not.toBeNull();
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
    for (const other of [tokens.workspace, tokens.folder, tokens.list, fx.ctx]) {
      expect(await domainErrorOf(core.findTasks(other, { today: TODAY, includeClosed: true, limit: 1, cursor }))).toEqual(mismatch);
    }
    expect((await core.findTasks(tokens.space, { today: TODAY, includeClosed: true, limit: 1, cursor })).items).toHaveLength(1);
  });
});

describe('[core:token-scope-context] the graph expansion with the token scope', () => {
  it('[core:token-scope-context] a list root neither returns nor goes through a neighbor of another list, of a "Local only" space or of an archived list; the person sees the live ones', async () => {
    const listRoot = await contextOf(tokens.list, centers.chain.ref, 2);
    expect(listRoot).toEqual([centers.chain.id]);

    const workspace = await core.expandContext(tokens.workspace, { ref: centers.chain.ref, depth: 2 });
    expect(workspace.neighbors.map((neighbor) => [neighbor.depth, neighbor.node.id])).toEqual([
      [1, chain.bridgeL0],
      [2, chain.beyondA],
    ]);

    const person = await core.expandContext(fx.ctx, { ref: centers.chain.ref, depth: 2 });
    expect(sorted(person.neighbors.filter((neighbor) => neighbor.depth === 1).map((neighbor) => neighbor.node.id))).toEqual(sorted([chain.bridgeL0, chain.bridgeLL]));
    expect(sorted(person.neighbors.filter((neighbor) => neighbor.depth === 2).map((neighbor) => neighbor.node.id))).toEqual(sorted([chain.beyondA, chain.beyondB]));
    expect(person.neighbors.map((neighbor) => neighbor.node.id)).not.toContain(chain.bridgeAL);
    expect(person.neighbors.map((neighbor) => neighbor.node.id)).not.toContain(chain.beyondC);
  });

  it('[core:token-scope-context] with a workspace root, a task in an archived list is not_found as the center, like one that does not exist', async () => {
    const archived = await domainErrorOf(core.expandContext(tokens.workspace, { ref: chain.archivedRef }));
    expect(archived).toEqual({ kind: 'not_found', resource: 'task' });
    expect(archived).toEqual(await domainErrorOf(core.expandContext(tokens.workspace, { ref: 'TASK-999999' })));
    const archivedDoc = placed.find((item) => item.kind === 'doc' && item.place === w.AF);
    expect(await domainErrorOf(core.expandContext(tokens.workspace, { ref: archivedDoc?.ref ?? '' }))).toEqual({ kind: 'not_found', resource: 'doc' });
  });

  it('[core:token-scope-context] the token strategy makes one query per level, however many candidates the level has', async () => {
    const query = vi.spyOn(testDb.pool, 'query');
    try {
      const scopeQueries = () => query.mock.calls.filter((call) => JSON.stringify(call[0]).includes('scope_space')).length;
      await core.expandContext(tokens.workspace, { ref: centers.chain.ref, depth: 2 });
      expect(scopeQueries()).toBe(3);
      query.mockClear();
      await core.expandContext(tokens.workspace, { ref: centers.hub.ref, depth: 1, limit: 25 });
      expect(scopeQueries()).toBe(2);
    } finally {
      query.mockRestore();
    }
  });
});

describe('[core:search-scope-param-refused] the search scope argument is only for a reader with no token', () => {
  it('[core:search-scope-param-refused] with a token in the context and the scope argument, the search is forbidden and reads nothing', async () => {
    const query = vi.spyOn(testDb.pool, 'query');
    const connect = vi.spyOn(testDb.pool, 'connect');
    try {
      for (const name of ROOT_NAMES) {
        for (const scope of [{ roots: [AgentRoot.parse({ kind: 'workspace' })], hideLocalOnly: false }, { roots: [AgentRoot.parse(roots[name])], hideLocalOnly: true }]) {
          expect(await domainErrorOf(core.search(tokens[name], { q: WORD }, scope))).toEqual({ kind: 'forbidden' });
        }
      }
      expect(query).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    } finally {
      query.mockRestore();
      connect.mockRestore();
    }
  });

  it('[core:search-scope-param-refused] with no token and the scope argument (the chat), the search answers as before', async () => {
    const hidden = await searchAll(fx.ctx, {});
    expect(sorted(hidden)).toEqual(idsOf(placed.filter((item) => item.word)));
    const chat = (hideLocalOnly: boolean) =>
      allPages((cursor) => core.search(fx.ctx, { q: WORD, limit: PAGE, cursor }, { roots: [AgentRoot.parse({ kind: 'workspace' })], hideLocalOnly }));
    expect(sorted(await chat(true))).toEqual(idsOf(placed.filter((item) => item.word && inPlace(admitted('workspace'))(item))));
    expect(sorted(await chat(false))).toEqual(idsOf(placed.filter((item) => item.word && inPlace(admitted('person'))(item))));
  });

  it('[core:search-scope-param-refused] with a token and no argument, the search gives the same as the search of before with { roots: the places, hideLocalOnly: true }', async () => {
    for (const name of ROOT_NAMES) {
      const before = await allPages((cursor) => core.search(fx.ctx, { q: WORD, limit: PAGE, cursor }, { roots: [AgentRoot.parse(roots[name])], hideLocalOnly: true }));
      const now = await searchAll(tokens[name]);
      expect(sorted(now), name).toEqual(sorted(before));
      expect(now.length, name).toBe(new Set(now).size);
    }
  });
});

function randomUUIDLike(place: string): string {
  const id = randomUUID();
  const kind = kindOf[place];
  if (kind === undefined) throw new Error('unknown place');
  kindOf[id] = kind;
  return id;
}
