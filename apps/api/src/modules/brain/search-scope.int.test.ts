import { AgentRoot, DocLocation, SearchToolOutput, type AgentRootInput, type ExecutionContextInput, type FindTasksOutput, type ListDocsOutput, type SearchPage } from '@physalis/contracts';
import { createCore, indexItem, type ApiCore } from '@physalis/core';
import { createCoreFixture, createFolder, createList, createSpace, issueConnection, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../test-kit/fake-core.ts';
import { connectClient, startApi, structured, type RunningApi } from '../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const WORD = 'Chimera';

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let fx: CoreFixture;

interface Item {
  readonly id: string;
  readonly ref: string;
}
interface PlacedTask extends Item {
  readonly listId: string;
}
interface PlacedDoc extends Item {
  readonly location: DocLocation;
}

const world: {
  folder: string;
  listInFolder: string;
  otherSpace: string;
  otherList: string;
  localSpace: string;
  localList: string;
  archivedFolder: string;
  archivedList: string;
  tasks: PlacedTask[];
  outside: PlacedTask[];
  docs: PlacedDoc[];
} = {
  folder: '',
  listInFolder: '',
  otherSpace: '',
  otherList: '',
  localSpace: '',
  localList: '',
  archivedFolder: '',
  archivedList: '',
  tasks: [],
  outside: [],
  docs: [],
};

const key = () => `k-${randomUUID()}`;

const tokens = new Map<string, ExecutionContextInput>();
const rootKey = (root: AgentRootInput): string => (root.kind === 'workspace' ? 'workspace' : `${root.kind}:${root.id}`);

function tokenFor(root: AgentRootInput): ExecutionContextInput {
  const token = tokens.get(rootKey(root));
  if (token === undefined) throw new Error(`no token for the root ${rootKey(root)}`);
  return token;
}

async function task(listId: string, title: string, descriptionMd = ''): Promise<PlacedTask> {
  const { response } = await core.createTask(fx.ctx, { listId, title, descriptionMd }, key());
  return { id: response.id, ref: response.ref, listId };
}

async function doc(place: { readonly kind: DocLocation['kind']; readonly id: string }, title: string): Promise<PlacedDoc> {
  const location = DocLocation.parse(place);
  const { response } = await core.createDoc(fx.ctx, { title, location, contentMd: `Text of the ${WORD} in ${title}.` }, key());
  await indexItem(testDb.db, fx.workspaceId, response.id);
  return { id: response.id, ref: response.ref, location };
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  fx = await createCoreFixture(testDb.db, 'Workspace of the root in the search');
  const ws = fx.workspaceId;
  world.folder = (await createFolder(testDb.db, { workspaceId: ws, spaceId: fx.spaceId, name: 'Folder of the root' })).id;
  world.listInFolder = (await createList(testDb.db, { workspaceId: ws, spaceId: fx.spaceId, folderId: world.folder, name: 'Folder list' })).list.id;
  world.otherSpace = (await createSpace(testDb.db, { workspaceId: ws, name: 'Another space', position: 'a1' })).id;
  world.otherList = (await createList(testDb.db, { workspaceId: ws, spaceId: world.otherSpace, name: 'Outside list' })).list.id;
  world.localSpace = (await createSpace(testDb.db, { workspaceId: ws, name: 'Local only space', position: 'a2' })).id;
  world.localList = (await createList(testDb.db, { workspaceId: ws, spaceId: world.localSpace, name: 'Local only list' })).list.id;
  world.archivedFolder = (await createFolder(testDb.db, { workspaceId: ws, spaceId: fx.spaceId, name: 'Archived folder' })).id;
  const listInArchivedFolder = (await createList(testDb.db, { workspaceId: ws, spaceId: fx.spaceId, folderId: world.archivedFolder, name: 'List in the archived folder' })).list.id;
  world.archivedList = (await createList(testDb.db, { workspaceId: ws, spaceId: fx.spaceId, name: 'Archived list' })).list.id;

  for (let index = 0; index < 55; index += 1) world.outside.push(await task(world.otherList, `${WORD} ${WORD} outside ${String(index)}`, `${WORD} ${WORD} ${WORD}`));
  for (const [listId, title] of [
    [fx.listId, 'direct list'],
    [world.listInFolder, 'list of the folder'],
    [world.localList, 'Local only'],
    [listInArchivedFolder, 'archived folder'],
    [world.archivedList, 'archived list'],
  ] as const) {
    world.tasks.push(await task(listId, `${WORD} in ${title}`));
  }
  world.tasks.push(...world.outside);
  for (const [location, title] of [
    [{ kind: 'space', id: fx.spaceId }, 'space'],
    [{ kind: 'folder', id: world.folder }, 'folder'],
    [{ kind: 'list', id: world.listInFolder }, 'list of the folder'],
    [{ kind: 'list', id: fx.listId }, 'direct list'],
    [{ kind: 'space', id: world.otherSpace }, 'other space'],
    [{ kind: 'space', id: world.localSpace }, 'space Local only'],
    [{ kind: 'folder', id: world.archivedFolder }, 'archived folder'],
    [{ kind: 'list', id: listInArchivedFolder }, 'list in the archived folder'],
    [{ kind: 'list', id: world.archivedList }, 'archived list'],
  ] as const) {
    world.docs.push(await doc(location, `Doc ${title}`));
  }
  const parityRoots: AgentRootInput[] = [
    { kind: 'workspace' },
    ...[fx.spaceId, world.otherSpace, world.localSpace].map((id) => ({ kind: 'space' as const, id })),
    ...[world.folder, world.archivedFolder].map((id) => ({ kind: 'folder' as const, id })),
    ...[world.listInFolder, fx.listId, world.archivedList].map((id) => ({ kind: 'list' as const, id })),
  ];
  for (const root of parityRoots) {
    const { connection } = await issueConnection(core, fx.ctx, { name: `Parity ${rootKey(root)}`, scopes: [], places: [root] }, clock.now());
    tokens.set(rootKey(root), { workspaceId: ws, actorId: connection.agent.id, tokenId: connection.id });
  }
  await core.setSpaceAiPolicy(fx.ctx, world.localSpace, { aiPolicy: 'local_only' }, key());
  await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE workspace_id = $1 AND id = $2', [ws, world.archivedFolder]);
  await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE workspace_id = $1 AND id = $2', [ws, world.archivedList]);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

async function searchAll(token: ExecutionContextInput, kinds?: ('task' | 'doc')[]): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: SearchPage = await core.search(token, { q: WORD, limit: 50, cursor, ...(kinds === undefined ? {} : { kinds }) });
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return seen;
}

async function findAll(token: ExecutionContextInput): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: FindTasksOutput = await core.findTasks(token, { today: '2026-11-23', includeClosed: true, limit: 50, cursor });
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return seen;
}

async function docsAll(token: ExecutionContextInput): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: ListDocsOutput = await core.listDocs(token, { limit: 50, cursor });
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return seen;
}

describe('[core:search-root-scope] the root and "Local only" in the query', () => {
  it('[core:search-root-scope] with a workspace, space, folder and list root, the result matches the collection reads of the core with the same token', async () => {
    const wordTasks = new Set(world.tasks.map((item) => item.id));
    const wordDocs = new Set(world.docs.map((item) => item.id));
    const roots: AgentRootInput[] = [
      { kind: 'workspace' },
      { kind: 'space', id: fx.spaceId },
      { kind: 'space', id: world.otherSpace },
      { kind: 'space', id: world.localSpace },
      { kind: 'folder', id: world.folder },
      { kind: 'folder', id: world.archivedFolder },
      { kind: 'list', id: world.listInFolder },
      { kind: 'list', id: fx.listId },
      { kind: 'list', id: world.archivedList },
    ];
    const reached: Record<string, number> = {};
    for (const input of roots) {
      const token = tokenFor(input);
      const tasks = (await findAll(token)).filter((id) => wordTasks.has(id));
      const docs = (await docsAll(token)).filter((id) => wordDocs.has(id));
      const nodes = new Set<string>((await core.listHierarchyInScope(token)).nodes.map((node) => node.id));
      const byTree = [...world.tasks.filter((item) => nodes.has(item.listId)), ...world.docs.filter((item) => nodes.has(item.location.id))].map((item) => item.id);
      expect(new Set([...tasks, ...docs]), JSON.stringify(input)).toEqual(new Set(byTree));
      const found = await searchAll(token);
      expect(new Set(found), JSON.stringify(input)).toEqual(new Set([...tasks, ...docs]));
      expect(found.length).toBe(new Set(found).size);
      reached[rootKey(input)] = found.length;
    }
    expect(reached).toEqual({
      workspace: 55 + 2 + 5,
      [rootKey({ kind: 'space', id: fx.spaceId })]: 2 + 4,
      [rootKey({ kind: 'space', id: world.otherSpace })]: 55 + 1,
      [rootKey({ kind: 'space', id: world.localSpace })]: 0,
      [rootKey({ kind: 'folder', id: world.folder })]: 1 + 2,
      [rootKey({ kind: 'folder', id: world.archivedFolder })]: 0,
      [rootKey({ kind: 'list', id: world.listInFolder })]: 1 + 1,
      [rootKey({ kind: 'list', id: fx.listId })]: 1 + 1,
      [rootKey({ kind: 'list', id: world.archivedList })]: 0,
    });
  });

  it('[core:search-root-scope] the first 50 of the workspace are outside the root, and the limit applies after the scope', async () => {
    const person = await core.search(fx.ctx, { q: WORD, limit: 50, kinds: ['task'] });
    const outside = new Set(world.outside.map((item) => item.id));
    expect(person.items.every((item) => outside.has(item.id))).toBe(true);
    const inFolder = await core.search(tokenFor({ kind: 'folder', id: world.folder }), { q: WORD, limit: 50 });
    const expected = [world.tasks.find((item) => item.listId === world.listInFolder)?.id, ...world.docs.filter((item) => item.location.id === world.folder || item.location.id === world.listInFolder).map((item) => item.id)];
    expect(new Set(inFolder.items.map((item) => item.id))).toEqual(new Set(expected));
    const local = await core.search(fx.ctx, { q: WORD }, { roots: [AgentRoot.parse({ kind: 'space', id: world.localSpace })], hideLocalOnly: false });
    expect(local.items.map((item) => item.kind).sort()).toEqual(['doc', 'task']);
  });
});

describe('[mcp:search-respects-root] the MCP search with a root', () => {
  it('[mcp:search-respects-root] with the first 50 from another folder, the token rooted in the folder finds the task and its docs, across two pages', async () => {
    const { token } = await issueConnection(core, fx.ctx, { name: 'Token of the folder', scopes: [], places: [{ kind: 'folder', id: world.folder }] }, clock.now());
    const mcp = await connectClient(api.mcpUrl, token);
    try {
      const first = structured(await mcp.call('search', { q: WORD, limit: 2 }), SearchToolOutput);
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = structured(await mcp.call('search', { q: WORD, limit: 2, cursor: first.nextCursor }), SearchToolOutput);
      expect(second.nextCursor).toBeNull();
      const found = [...first.items, ...second.items];
      const folderTask = world.tasks.find((item) => item.listId === world.listInFolder);
      expect(found.map((item) => item.ref).sort()).toEqual(
        [folderTask?.ref, ...world.docs.filter((item) => item.location.id === world.folder || item.location.id === world.listInFolder).map((item) => item.ref)].sort(),
      );
      expect(found.map((item) => item.kind).sort()).toEqual(['doc', 'doc', 'task']);
    } finally {
      await mcp.close();
    }
  });
});
