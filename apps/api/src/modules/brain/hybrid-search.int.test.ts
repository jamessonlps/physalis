import { createAiRuntime, readAiEnv, type AiRuntime } from '@physalis/ai';
import { ErrorResponse, SearchPage, SearchToolOutput } from '@physalis/contracts';
import { createCore, indexItem, type ApiCore, type EmbeddingPortFactory } from '@physalis/core';
import {
  createCoreFixture,
  createFakeEmbeddingPort,
  FAKE_CLOUD_SPACE,
  FAKE_PORT_DIMENSION,
  issueConnection,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createQueryEmbeddingPort } from './query-embedding.ts';
import { createClient, loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { asAiResolver, memoryLogger, movableClock, TEST_CONFIG } from '../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type McpClient, type RunningApi } from '../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const env = readAiEnv({ AI_PROVIDER: 'fake' });
const runtime = createAiRuntime({ env });
const logs = memoryLogger();

let testDb: TestDb;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const key = () => `k-${randomUUID()}`;
const auroraCtx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });

async function personClient(core: ApiCore) {
  const app = createApp({ core, ai: asAiResolver(runtime), clock, config: { ...TEST_CONFIG, validateResponses: true }, logger: logs.logger });
  return createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
}

async function pageOf(response: Response): Promise<SearchPage> {
  expect(response.status).toBe(200);
  return SearchPage.parse(await response.json());
}

function axis(index: number): number[] {
  return Array.from({ length: FAKE_PORT_DIMENSION }, (_, position) => (position === index ? 1 : 0));
}
const vectorOf = (text: string) => (text === 'feline' || /\b(cat|kitty)\b/iu.test(text) ? axis(0) : undefined);

async function reservedRows(workspaceId: string): Promise<number> {
  const { rows } = await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ai_usage WHERE workspace_id = $1 AND state = 'reserved'`, [workspaceId]);
  return rows[0]?.total ?? 0;
}

describe('[api:hybrid-search-end-to-end] the route with the core, the fake provider and the query port', () => {
  it('[api:hybrid-search-end-to-end] returns task and doc without degrading; with the provider down, it degrades; a session from another workspace sees nothing', async () => {
    const queryEmbedding = createQueryEmbeddingPort({ runtime, env: env.embedding, log: logs.logger });
    const core = createCore(testDb.db, { queryEmbedding });
    const indexer = createFakeEmbeddingPort();
    const [space] = aurora.spaceIds;
    const { response: task } = await core.createTask(auroraCtx(), { listId: aurora.lists[0]?.id ?? '', title: 'Blowgun of the script' }, key());
    const { response: doc } = await core.createDoc(auroraCtx(), { title: 'Notes', location: { kind: 'space', id: space }, contentMd: 'The blowgun stays in the closet.' }, key());
    for (const id of [task.id, doc.id]) await indexItem(testDb.db, aurora.id, id, { embedding: indexer });

    const api = await personClient(core);
    const ok = await pageOf(await api.get(`/workspaces/${aurora.id}/search?q=blowgun`));
    expect(ok).toMatchObject({ degraded: false, layers: ['lexical', 'semantic'] });
    expect(new Map<string, string>(ok.items.map((item) => [item.id, item.kind]))).toEqual(new Map<string, string>([[task.id, 'task'], [doc.id, 'doc']]));
    expect(await reservedRows(aurora.id)).toBe(0);

    const mcpApi = await startApi(core, clock);
    try {
      const { token } = await issueConnection(core, auroraCtx(), { name: 'Token end to end', scopes: [], places: [{ kind: 'workspace' }] }, clock.now());
      const mcp = await connectClient(mcpApi.mcpUrl, token);
      try {
        const viaMcp = structured(await mcp.call('search', { q: 'blowgun' }), SearchToolOutput);
        expect(viaMcp).toMatchObject({ degraded: false, layers: ['lexical', 'semantic'] });
        expect(new Set(viaMcp.items.map((item) => item.id))).toEqual(new Set([task.id, doc.id]));
      } finally {
        await mcp.close();
      }
    } finally {
      await mcpApi.close();
    }

    const down: AiRuntime = { ...runtime, provider: (id) => runtime.provider(id), loadSdk: () => Promise.reject(new Error('the provider went down')) };
    const failing = await personClient(createCore(testDb.db, { queryEmbedding: createQueryEmbeddingPort({ runtime: down, env: env.embedding, log: logs.logger }) }));
    const degraded = await pageOf(await failing.get(`/workspaces/${aurora.id}/search?q=blowgun`));
    expect(degraded).toMatchObject({ degraded: true, layers: ['lexical'] });
    expect(degraded.items.map((item) => item.id)).toEqual(ok.items.map((item) => item.id));
    expect(await reservedRows(aurora.id)).toBe(0);

    expect((await pageOf(await api.get(`/workspaces/${breeze.id}/search?q=blowgun`))).items).toEqual([]);
    const stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
    const refused = await api.get(`/workspaces/${stranger.workspaceId}/search?q=blowgun`);
    expect([403, 404]).toContain(refused.status);
    ErrorResponse.parse(await refused.json());
    expect(logs.text()).not.toContain('blowgun');
  });
});

describe('the search tool through the real MCP', () => {
  let core: ApiCore;
  let roomy: RunningApi;
  let tight: RunningApi;
  const port = createFakeEmbeddingPort({ vectorOf });
  const factory: EmbeddingPortFactory = () => port;

  beforeAll(async () => {
    core = createCore(testDb.db, { queryEmbedding: factory });
    roomy = await startApi(core, clock);
    tight = await startApi(core, clock, { responseTokenLimit: 400 });
  });

  afterAll(async () => {
    await roomy.close();
    await tight.close();
  });

  async function token(): Promise<string> {
    return (await issueConnection(core, auroraCtx(), { name: `Reader ${randomUUID().slice(0, 6)}`, scopes: [], places: [{ kind: 'workspace' }] }, clock.now())).token;
  }

  async function withClient<T>(api: RunningApi, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
    const mcp = await connectClient(api.mcpUrl, await token());
    try {
      return await fn(mcp);
    } finally {
      await mcp.close();
    }
  }

  it('[mcp:search-filters-keyset] filters and kinds in the tool, keyset across more than one page, degraded and layers; a cursor from another query is refused; the cut redoes the nextCursor', async () => {
    const [list, other] = aurora.lists;
    if (list === undefined || other === undefined) throw new Error('seed without lists');
    const created: string[] = [];
    for (const title of ['Cat one', 'Cat two', 'Cat three', 'Cat four']) created.push((await core.createTask(auroraCtx(), { listId: list.id, title, descriptionMd: `Description long of the cat. ${'text '.repeat(150)}` }, key())).response.id);
    const elsewhere = (await core.createTask(auroraCtx(), { listId: other.id, title: 'Cat of another list' }, key())).response.id;
    const listDoc = (await core.createDoc(auroraCtx(), { title: 'Kitty doc', location: { kind: 'list', id: list.id }, contentMd: 'The kitty sleeps.' }, key())).response.id;
    for (const id of [...created, elsewhere, listDoc]) await indexItem(testDb.db, aurora.id, id, { embedding: port });

    const args = { q: 'feline', listIds: [list.id], updatedFrom: new Date(Date.now() - 3_600_000).toISOString(), updatedTo: new Date(Date.now() + 3_600_000).toISOString() };
    await withClient(roomy, async (mcp) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: SearchToolOutput = structured(await mcp.call('search', { ...args, limit: 2, ...(cursor === null ? {} : { cursor }) }), SearchToolOutput);
        expect(page).toMatchObject({ degraded: false, layers: ['lexical', 'semantic'] });
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor !== null);
      expect(pages).toBe(3);
      expect(new Set(seen)).toEqual(new Set([...created, listDoc]));
      expect(seen).toHaveLength(5);

      const onlyDocs = structured(await mcp.call('search', { ...args, kinds: ['doc'] }), SearchToolOutput);
      expect(onlyDocs.items.map((item) => item.id)).toEqual([listDoc]);
      const closed = structured(await mcp.call('search', { ...args, statusGroups: ['closed'] }), SearchToolOutput);
      expect(closed.items).toEqual([]);

      const first = structured(await mcp.call('search', { ...args, limit: 2 }), SearchToolOutput);
      const mismatch = errorOf(await mcp.call('search', { q: 'feline', limit: 2, cursor: first.nextCursor }));
      expect(mismatch.details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    });

    const roomyIds = await withClient(roomy, async (mcp) => structured(await mcp.call('search', { ...args, limit: 50 }), SearchToolOutput).items.map((item) => item.id));
    await withClient(tight, async (mcp) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let cut = false;
      do {
        const page: SearchToolOutput = structured(await mcp.call('search', { ...args, limit: 50, ...(cursor === null ? {} : { cursor }) }), SearchToolOutput);
        if (page.nextCursor !== null) cut = true;
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(cut).toBe(true);
      expect(seen).toEqual(roomyIds);
    });
  });

  it('[mcp:search-local-only-invisible] a task, doc and chunk from a "Local only" space never appear through MCP, nor through the semantic layer; the cloud receives nothing from the space; the person sees them through the route', async () => {
    const { response: localSpace } = await core.createSpace(auroraCtx(), { name: 'Journal Local only' }, key());
    const { response: localList } = await core.createList(auroraCtx(), { spaceId: localSpace.id, name: 'Notes' }, key());
    await core.setSpaceAiPolicy(auroraCtx(), localSpace.id, { aiPolicy: 'local_only' }, key());
    const hiddenTask = (await core.createTask(auroraCtx(), { listId: localList.id, title: 'Sick kitty', descriptionMd: "Kitty's medicine." }, key())).response;
    const hiddenDoc = (await core.createDoc(auroraCtx(), { title: 'Kitty appointment', location: { kind: 'space', id: localSpace.id }, contentMd: 'The kitty recovered well.' }, key())).response;
    const before = port.calls.length;
    for (const id of [hiddenTask.id, hiddenDoc.id]) await indexItem(testDb.db, aurora.id, id, { embedding: port });
    expect(port.calls.slice(before).every((call) => call.space.provider === 'fake_local')).toBe(true);

    const searchStart = port.calls.length;
    await withClient(roomy, async (mcp) => {
      for (const q of ['feline', 'kitty', hiddenTask.ref, hiddenDoc.ref]) {
        const page = structured(await mcp.call('search', { q, limit: 50 }), SearchToolOutput);
        const ids = page.items.map((item) => item.id);
        expect(ids).not.toContain(hiddenTask.id);
        expect(ids).not.toContain(hiddenDoc.id);
      }
      const semantic = structured(await mcp.call('search', { q: 'feline', limit: 50 }), SearchToolOutput);
      expect(semantic.layers).toEqual(['lexical', 'semantic']);
    });
    const cloudCalls = port.calls.slice(searchStart).filter((call) => call.space.provider === FAKE_CLOUD_SPACE.provider);
    expect(cloudCalls.length).toBeGreaterThan(0);
    for (const call of cloudCalls) {
      expect(call.scope.spaceIds).toEqual([]);
      expect(call.texts.every((text) => ['feline', 'kitty', hiddenTask.ref, hiddenDoc.ref].includes(text))).toBe(true);
    }

    const person = await personClient(core);
    const seen = await pageOf(await person.get(`/workspaces/${aurora.id}/search?q=feline&limit=50`));
    const byId = new Map(seen.items.map((item) => [item.id, item.matched]));
    expect(byId.get(hiddenTask.id)).toEqual(['semantic']);
    expect(byId.get(hiddenDoc.id)).toEqual(['semantic']);
  });
});
