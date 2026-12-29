import { randomUUID } from 'node:crypto';
import type { SearchInput, SearchPage, ExecutionContextInput } from '@physalis/contracts';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import {
  createCoreFixture,
  createFakeEmbeddingPort,
  createList,
  FAKE_CLOUD_SPACE,
  FAKE_LOCAL_SPACE,
  FAKE_PORT_DIMENSION,
  openTestDb,
  type CoreFixture,
  type FakeEmbeddingPort,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeHybridSearch } from '../domain/search-fusion.ts';
import { createCore, openCore } from '../../../create-core.ts';
import type { EmbeddingBudget, EmbeddingPort, EmbeddingPortFactory } from './embedding-port.ts';
import { indexItem } from './indexing.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let fx: CoreFixture;
let plain: ApiCore;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  plain = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Hybrid search workspace');
  exporter.reset();
});

const key = () => `k-${randomUUID()}`;

function axis(index: number): number[] {
  return Array.from({ length: FAKE_PORT_DIMENSION }, (_, position) => (position === index ? 1 : 0));
}

function vectorOf(text: string): readonly number[] | undefined {
  if (text === 'feline' || /\b(cat|kitty)\b/iu.test(text)) return axis(0);
  if (text === 'temporal' || /\b(rain|storm)\b/iu.test(text)) return axis(1);
  return undefined;
}

function semanticPort(options: Parameters<typeof createFakeEmbeddingPort>[0] = {}): FakeEmbeddingPort {
  return createFakeEmbeddingPort({ local: null, vectorOf, ...options });
}

function coreWith(port: EmbeddingPort, timeoutMs?: number): ApiCore {
  return createCore(testDb.db, { queryEmbedding: () => port, ...(timeoutMs === undefined ? {} : { searchSemanticTimeoutMs: timeoutMs }) });
}

async function task(title: string, descriptionMd = '', listId = fx.listId, owner: CoreFixture = fx) {
  const { response } = await plain.createTask(owner.ctx, { listId, title, descriptionMd }, key());
  return response;
}

async function doc(title: string, contentMd: string, location: { kind: 'space' | 'folder' | 'list'; id: string } = { kind: 'space', id: fx.spaceId }, owner: CoreFixture = fx) {
  const { response } = await plain.createDoc(owner.ctx, { title, location, contentMd }, key());
  return response;
}

async function index(ids: readonly string[], port: EmbeddingPort, owner: CoreFixture = fx) {
  for (const id of ids) await indexItem(testDb.db, owner.workspaceId, id, { embedding: port });
}

const ids = (page: SearchPage) => page.items.map((item) => item.id);

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function reservedRows(workspaceId = fx.workspaceId): Promise<number> {
  const { rows } = await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ai_usage WHERE workspace_id = $1 AND state = 'reserved'`, [workspaceId]);
  return rows[0]?.total ?? 0;
}

function budgetedPort(budget: EmbeddingBudget, behavior: { limitMicros?: number; slow?: boolean } = {}): EmbeddingPort {
  const inner = semanticPort();
  return {
    spaces: inner.spaces,
    embed: async (texts, space, scope) => {
      const now = new Date();
      const reservation = await budget.reserveAiCall(
        scope.context,
        {
          callId: randomUUID(),
          provider: 'fake',
          providerKind: 'cloud',
          model: space.model,
          feature: 'search',
          estimateMicros: 10,
          scopeSpaceIds: [...scope.spaceIds],
          limitMicros: behavior.limitMicros ?? 1_000_000,
          maxInFlight: 10,
          expiresInSeconds: 120,
        },
        now,
      );
      try {
        if (behavior.slow === true) {
          await new Promise((_, reject) => {
            scope.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
        }
        const vectors = await inner.embed(texts, space, scope);
        await budget.settleAiCall(scope.context, reservation.usageId, { costMicros: 1, inputTokens: 1, outputTokens: 0 }, now);
        return vectors;
      } catch (error) {
        await budget.releaseAiCall(scope.context, reservation.usageId, { errorCode: 'aborted' }, now);
        throw error;
      }
    },
  };
}

async function eventually(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('the condition did not arrive');
}

async function felines(port: EmbeddingPort) {
  const both = await task('Feline from the neighbor', 'The cat of the neighbor climbed onto the roof.');
  const lexicalOnly = await task('Feline report');
  const semanticOnly = await doc('Precautions', 'Vaccinate the cat every year.\n\nAnd give fresh water.');
  const commented = await task('Pending item of the home');
  await plain.addComment(fx.ctx, commented.id, { bodyMd: 'The kitty ran away again.' }, key());
  const unrelated = await task('Expense spreadsheet');
  await index([both.id, lexicalOnly.id, semanticOnly.id, commented.id, unrelated.id], port);
  return { both, lexicalOnly, semanticOnly, commented, unrelated };
}

describe('[core:hybrid-search-merge] the layers merged by RRF', () => {
  it('[core:hybrid-search-merge] by meaning only, by word only and by both come out in RRF order, with task and doc together', async () => {
    const port = semanticPort();
    const items = await felines(port);
    const page = await coreWith(port).search(fx.ctx, { q: 'feline' });

    expect(page.layers).toEqual(['lexical', 'semantic']);
    expect(page.degraded).toBe(false);
    expect(page.items[0]).toMatchObject({ id: items.both.id, kind: 'task', matched: ['lexical', 'semantic'] });
    const byId = new Map(page.items.map((item) => [item.id, item]));
    expect(byId.get(items.lexicalOnly.id)).toMatchObject({ kind: 'task', matched: ['lexical'] });
    expect(byId.get(items.semanticOnly.id)).toMatchObject({ kind: 'doc', ref: items.semanticOnly.ref, matched: ['semantic'], location: { kind: 'space', id: fx.spaceId } });
    expect(byId.get(items.commented.id)).toMatchObject({ kind: 'task', matched: ['semantic'] });
    expect(byId.has(items.unrelated.id)).toBe(false);
    const scores = page.items.map((item) => item.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(page.items[0]?.score).toBeCloseTo(1 / 61 + 1 / 61, 10);

    const found = byId.get(items.semanticOnly.id);
    expect(found?.snippet).toEqual([{ text: 'Vaccinate the cat every year. And give fresh water.', match: false }]);
    expect(byId.get(items.lexicalOnly.id)?.snippet).toBeNull();

    expect(ids(await coreWith(port).search(fx.ctx, { q: 'feline', kinds: ['doc'] }))).toEqual([items.semanticOnly.id]);
    expect((await coreWith(port).search(fx.ctx, { q: 'feline', kinds: ['task'] })).items.every((item) => item.kind === 'task')).toBe(true);

    const queries = port.calls.filter((call) => call.texts.length === 1 && call.texts[0] === 'feline');
    expect(queries.length).toBe(3);
    expect(queries[0]?.scope.spaceIds).toEqual([]);
    expect(queries[0]?.scope.signal).toBeInstanceOf(AbortSignal);
  });

  it('[core:hybrid-search-merge] the doc found by the word brings the snippet of its best chunk, without the header', async () => {
    const port = semanticPort();
    const found = await doc('Script', 'Short introduction.\n\n## Details\n\nThe budget of the trip stays in this section.');
    await index([found.id], port);
    const page = await coreWith(port).search(fx.ctx, { q: 'budget' });
    expect(page.items).toHaveLength(1);
    const snippet = page.items[0]?.snippet ?? [];
    expect(snippet.some((part) => part.match && part.text === 'budget')).toBe(true);
    expect(snippet.map((part) => part.text).join('')).not.toContain('DOC-');
  });
  it('[core:hybrid-search-merge] an item that disappears between the fusion and the page read is left out', async () => {
    const port = semanticPort();
    const items = await felines(port);
    const vanishing: EmbeddingPort = {
      spaces: port.spaces,
      embed: async (texts, space, scope) => {
        await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE workspace_id = $1 AND id = ANY($2::uuid[])', [fx.workspaceId, [items.both.id, items.semanticOnly.id]]);
        return port.embed(texts, space, scope);
      },
    };
    const page = await coreWith(vanishing).search(fx.ctx, { q: 'feline' });
    expect(ids(page)).not.toContain(items.both.id);
    expect(ids(page)).not.toContain(items.semanticOnly.id);
    expect(ids(page)).toContain(items.lexicalOnly.id);
  });
});

describe('[core:search-two-languages] words in Portuguese and in English, in tasks and docs', () => {
  it('[core:search-two-languages] the plural finds the singular of a task and of a doc, in each language, with the snippet marked', async () => {
    const port = semanticPort({ cloud: null });
    const agenda = await task('Agenda', 'Notes for the meeting.');
    const guide = await doc('Guide', 'How to run a meeting.');
    const plan = await doc('Plano', 'As reuniões começam cedo.');
    await index([agenda.id, guide.id, plan.id], port);

    const english = await plain.search(fx.ctx, { q: 'meetings' });
    expect(new Set(ids(english))).toEqual(new Set([agenda.id, guide.id]));
    for (const item of english.items) expect(item.snippet?.filter((part) => part.match).map((part) => part.text)).toEqual(['meeting']);
    const portuguese = await plain.search(fx.ctx, { q: 'reunião' });
    expect(ids(portuguese)).toEqual([plan.id]);
    expect(portuguese.items[0]?.snippet?.filter((part) => part.match).map((part) => part.text)).toEqual(['reuniões']);
  });
});

describe('[core:search-degraded-no-embedding] the semantic layer turned off or failing', () => {
  it('[core:search-degraded-no-embedding] without a port, or without a space with a vector, only the lexical one, with no call and no reservation', async () => {
    const indexer = semanticPort();
    const items = await felines(indexer);
    const lexical = await plain.search(fx.ctx, { q: 'feline' });
    expect(lexical).toMatchObject({ degraded: false, layers: ['lexical'] });
    expect(new Set(ids(lexical))).toEqual(new Set([items.both.id, items.lexicalOnly.id]));

    const localOnly = createFakeEmbeddingPort({ cloud: null, vectorOf });
    expect(await coreWith(localOnly).search(fx.ctx, { q: 'feline' })).toMatchObject({ degraded: false, layers: ['lexical'] });
    expect(localOnly.attempts()).toBe(0);
    const none = createFakeEmbeddingPort({ cloud: null, local: null });
    expect(await coreWith(none).search(fx.ctx, { q: 'feline' })).toMatchObject({ degraded: false, layers: ['lexical'] });
    expect(await reservedRows()).toBe(0);
  });

  it('[core:search-degraded-no-embedding] provider failing, deadline exceeded and daily cap refusing: degraded, the lexical result the same and no orphan reservation', async () => {
    const indexer = semanticPort();
    await felines(indexer);
    const lexical = await plain.search(fx.ctx, { q: 'feline' });

    const failing = semanticPort({ fail: () => new Error('provider down') });
    const outcomes: SearchPage[] = [await coreWith(failing).search(fx.ctx, { q: 'feline' })];
    outcomes.push(await createCore(testDb.db, { queryEmbedding: (budget) => budgetedPort(budget, { slow: true }), searchSemanticTimeoutMs: 50 }).search(fx.ctx, { q: 'feline' }));
    outcomes.push(await createCore(testDb.db, { queryEmbedding: (budget) => budgetedPort(budget, { limitMicros: 1 }) }).search(fx.ctx, { q: 'feline' }));
    const wrongDimension: EmbeddingPort = { spaces: indexer.spaces, embed: () => Promise.resolve([[1, 0]]) };
    outcomes.push(await coreWith(wrongDimension).search(fx.ctx, { q: 'feline' }));
    for (const page of outcomes) expect(page).toEqual({ ...lexical, degraded: true });
    await eventually(async () => (await reservedRows()) === 0);

    const accepted = await createCore(testDb.db, { queryEmbedding: (budget) => budgetedPort(budget) }).search(fx.ctx, { q: 'feline' });
    expect(accepted).toMatchObject({ degraded: false, layers: ['lexical', 'semantic'] });
    expect(await reservedRows()).toBe(0);
  });

  it('[core:search-degraded-no-embedding] openCore passes the query port through; a failure of the lexical one is a search error', async () => {
    const indexer = semanticPort();
    await felines(indexer);
    const factory: EmbeddingPortFactory = () => indexer;
    const opened = openCore(testDb.connectionString, { max: 2 }, { queryEmbedding: factory });
    try {
      expect((await opened.core.search(fx.ctx, { q: 'feline' })).layers).toEqual(['lexical', 'semantic']);
    } finally {
      await opened.close();
    }
    const storage = { endpoint: 'http://127.0.0.1:9', bucket: 'unused', accessKeyId: 'unused', secretAccessKey: 'unused', region: 'us-east-1' };
    const lexicalOnly = openCore(testDb.connectionString, { max: 2 }, { storage });
    try {
      expect(await lexicalOnly.core.search(fx.ctx, { q: 'feline' })).toMatchObject({ layers: ['lexical'], degraded: false });
    } finally {
      await lexicalOnly.close();
    }
    const stranger: ExecutionContextInput = { workspaceId: fx.workspaceId, actorId: randomUUID() };
    expect(await domainErrorOf(plain.search(stranger, { q: 'feline' }))).toMatchObject({ kind: 'forbidden' });
  });
});

describe('[core:search-fusion-keyset] keyset over the fusion', () => {
  it('[core:search-fusion-keyset] pages of 2 at a time cover everything without repeating or skipping, in the same order; swapped layers give cursor_stale', async () => {
    const port = semanticPort();
    const created = [];
    for (const title of ['Script of the cat', 'Script one', 'Script two', 'Script three', 'Script four']) created.push(await task(title));
    created.push(await doc('Script of the doc', 'Script of the trip with the cat.'));
    created.push(await doc('Kitty', 'The cat sleeps.'));
    await index(
      created.map((item) => item.id),
      port,
    );
    const hybrid = coreWith(port);
    const input: SearchInput = { q: 'script' };
    const whole = await hybrid.search(fx.ctx, { ...input, limit: 50 });
    expect(whole.items.length).toBe(6);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: SearchPage = await hybrid.search(fx.ctx, { ...input, limit: 2, cursor });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...ids(page));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(ids(whole));

    const first = await hybrid.search(fx.ctx, { ...input, limit: 2 });
    expect(first.layers).toEqual(['lexical', 'semantic']);
    expect(await domainErrorOf(plain.search(fx.ctx, { ...input, limit: 2, cursor: first.nextCursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_stale' }],
    });
    const lexicalFirst = await plain.search(fx.ctx, { ...input, limit: 2 });
    expect(await domainErrorOf(hybrid.search(fx.ctx, { ...input, limit: 2, cursor: lexicalFirst.nextCursor }))).toMatchObject({ issues: [{ code: 'cursor_stale' }] });
    for (const other of [{ q: 'other' }, { q: 'script', kinds: ['task' as const] }, { q: 'script', statusGroups: ['active' as const] }]) {
      expect(await domainErrorOf(hybrid.search(fx.ctx, { ...other, cursor: first.nextCursor }))).toMatchObject({ issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    }
    const hash = normalizeHybridSearch(input).queryHash;
    const forged = encodeCursor(hash, { x: false, s: '1', id: '00000000-0000-4000-8000-000000000000', l: ['lexical', 'semantic'] });
    expect(ids(await hybrid.search(fx.ctx, { ...input, cursor: forged }))).toEqual(ids(whole));
  });

  it('[core:search-fusion-keyset] the end of the first 100 of each list gives a null nextCursor', async () => {
    for (let index = 0; index < 103; index += 1) await task(`Inventory ${String(index)}`);
    const first = await plain.search(fx.ctx, { q: 'inventory', limit: 50, kinds: ['task'] });
    expect(first.items).toHaveLength(50);
    const second = await plain.search(fx.ctx, { q: 'inventory', limit: 50, kinds: ['task'], cursor: first.nextCursor });
    expect(second.items).toHaveLength(50);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...ids(first), ...ids(second)]).size).toBe(100);
  });
});

describe('[core:semantic-search-by-space] one semantic list per space', () => {
  it('[core:semantic-search-by-space] each active space is queried with its own model; two spaces become two lists; no vector, no call', async () => {
    const port = createFakeEmbeddingPort({ vectorOf });
    const cloudTask = await task('Draft of the cat');
    const { response: localSpace } = await plain.createSpace(fx.ctx, { name: 'Local only' }, key());
    const { response: localList } = await plain.createList(fx.ctx, { spaceId: localSpace.id, name: 'Local list' }, key());
    await plain.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const localTask = await task('Note of the kitty', '', localList.id);
    await index([cloudTask.id, localTask.id], port);

    const before = port.calls.length;
    const page = await coreWith(port).search(fx.ctx, { q: 'feline' });
    const queries = port.calls.slice(before);
    expect(queries.map((call) => call.space).sort((a, b) => a.provider.localeCompare(b.provider))).toEqual([FAKE_CLOUD_SPACE, FAKE_LOCAL_SPACE]);
    expect(queries.every((call) => call.texts.length === 1 && call.texts[0] === 'feline')).toBe(true);
    expect(new Set(ids(page))).toEqual(new Set([cloudTask.id, localTask.id]));
    expect(page.items.map((item) => item.score)).toEqual([1 / 61, 1 / 61]);

    await testDb.pool.query(`UPDATE embedding_spaces SET retired_at = now() WHERE workspace_id = $1 AND provider = 'fake'`, [fx.workspaceId]);
    const afterRetire = port.calls.length;
    const retired = await coreWith(port).search(fx.ctx, { q: 'feline' });
    expect(port.calls.slice(afterRetire).map((call) => call.space)).toEqual([FAKE_LOCAL_SPACE]);
    expect(ids(retired)).toEqual([localTask.id]);

    const current = await plain.getTask(fx.ctx, localTask.id);
    await plain.archiveTasks(fx.ctx, { tasks: [{ taskId: localTask.id, expectedRevision: current.revision }] }, key());
    expect((await coreWith(port).search(fx.ctx, { q: 'feline' })).items).toEqual([]);
  });
});

describe('[core:search-filters-and-docs] filters on both layers and docs', () => {
  it('[core:search-filters-and-docs] list, status group and period on both layers; listIds matches the doc of the list; statusGroups drops the docs; exact DOC-n first', async () => {
    const port = semanticPort();
    const { list: other, closed: otherClosed } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inList = await task('Cat in the list (main)');
    const elsewhere = await task('Cat in another list', '', other.id);
    const listDoc = await doc('List doc', 'The cat of the list.', { kind: 'list', id: fx.listId });
    const spaceDoc = await doc('Space doc', 'The cat of the space.');
    await plain.updateTask(fx.ctx, { taskId: elsewhere.id, expectedRevision: elsewhere.revision, changes: { statusId: otherClosed.id } }, key());
    await index([inList.id, elsewhere.id, listDoc.id, spaceDoc.id], port);
    const hybrid = coreWith(port);

    for (const q of ['cat', 'feline']) {
      expect(new Set(ids(await hybrid.search(fx.ctx, { q, listIds: [fx.listId] })))).toEqual(new Set([inList.id, listDoc.id]));
      expect(ids(await hybrid.search(fx.ctx, { q, statusGroups: ['closed'] }))).toEqual([elsewhere.id]);
    }
    expect((await hybrid.search(fx.ctx, { q: 'feline', kinds: ['doc'], statusGroups: ['active'] })).items).toEqual([]);
    const future = new Date(Date.now() + 60_000).toISOString();
    expect((await hybrid.search(fx.ctx, { q: 'feline', updatedFrom: future })).items).toEqual([]);
    const past = new Date(Date.now() - 60_000).toISOString();
    expect((await hybrid.search(fx.ctx, { q: 'feline', updatedTo: past })).items).toEqual([]);
    expect(new Set(ids(await hybrid.search(fx.ctx, { q: 'feline', updatedFrom: past, updatedTo: future })))).toEqual(new Set([inList.id, elsewhere.id, listDoc.id, spaceDoc.id]));

    const byDocRef = await hybrid.search(fx.ctx, { q: spaceDoc.ref.toLowerCase() });
    expect(byDocRef.items[0]).toMatchObject({ id: spaceDoc.id, kind: 'doc', matched: ['lexical'] });
    expect((await hybrid.search(fx.ctx, { q: inList.ref })).items[0]).toMatchObject({ id: inList.id, kind: 'task' });
    expect(ids(await hybrid.search(fx.ctx, { q: spaceDoc.ref, kinds: ['task'] }))).not.toContain(spaceDoc.id);

    const { response: folder } = await plain.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder' }, key());
    const folderDoc = await doc('Folder doc', 'The cat of the folder.', { kind: 'folder', id: folder.id });
    await index([folderDoc.id], port);
    expect((await hybrid.search(fx.ctx, { q: 'folder' })).items.find((item) => item.id === folderDoc.id)).toMatchObject({ location: { kind: 'folder', id: folder.id } });
    const unindexed = await doc('Without index', 'Text nobody indexed.');
    expect((await hybrid.search(fx.ctx, { q: unindexed.ref })).items).toEqual([expect.objectContaining({ id: unindexed.id, matched: ['lexical'], snippet: null })]);

    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(hybrid.search(fx.ctx, { q: 'cat', listIds: [stranger.listId] }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(hybrid.search(fx.ctx, { q: 'cat', updatedFrom: future, updatedTo: past }))).toMatchObject({ kind: 'validation' });
  });
});

describe('[core:search-isolated-by-workspace] nothing crosses workspaces', () => {
  it('[core:search-isolated-by-workspace] task, doc and chunk from another workspace with the same text and vector never get in', async () => {
    const port = semanticPort();
    const stranger = await createCoreFixture(testDb.db, 'Neighbor workspace');
    const mine = await task('Cat of home', 'Domestic feline.');
    const theirs = await task('Cat of home', 'Domestic feline.', stranger.listId, stranger);
    const theirDoc = await doc('Cat of home', 'Domestic feline.', { kind: 'space', id: stranger.spaceId }, stranger);
    await index([mine.id], port);
    await index([theirs.id, theirDoc.id], port, stranger);
    for (const q of ['feline', 'cat', theirs.ref, theirDoc.ref]) {
      const page = await coreWith(port).search(fx.ctx, { q });
      expect(ids(page)).not.toContain(theirs.id);
      expect(ids(page)).not.toContain(theirDoc.id);
    }
    expect(ids(await coreWith(port).search(stranger.ctx, { q: 'feline' }))).not.toContain(mine.id);
  });
});

describe('[core:hybrid-search-spans] the search spans', () => {
  it('[core:hybrid-search-spans] search.hybrid and search.semantic come out with the layers, degraded and counts, without the term or the snippet', async () => {
    const port = semanticPort();
    await felines(port);
    exporter.reset();
    await coreWith(port).search(fx.ctx, { q: 'feline' });
    await coreWith(semanticPort({ fail: () => new Error('outside') })).search(fx.ctx, { q: 'feline' });
    const spans = exporter.getFinishedSpans();
    const hybrid = spans.filter((span) => span.name === 'search.hybrid');
    const semantic = spans.filter((span) => span.name === 'search.semantic');
    expect(hybrid.map((span) => span.attributes['search.degraded'])).toEqual([false, true]);
    expect(hybrid.map((span) => span.attributes['search.result_layers'])).toEqual([['lexical', 'semantic'], ['lexical']]);
    expect(hybrid[0]?.attributes).toMatchObject({ workspace_id: fx.workspaceId, feature: 'search', 'search.result_count': 4 });
    expect(Number(hybrid[0]?.attributes['search.candidate_count'])).toBeGreaterThan(0);
    expect(semantic.map((span) => span.attributes['search.degraded'])).toEqual([false, true]);
    for (const span of [...hybrid, ...semantic]) {
      for (const [name, value] of Object.entries(span.attributes)) {
        expect(ALLOWED_ATTRIBUTES.has(name)).toBe(true);
        expect(JSON.stringify(value)).not.toMatch(/feline|cat|kitty|Vaccinate/u);
      }
    }
  });
});
