import { CHUNK_TEXT_MAX as CONTRACT_CHUNK_TEXT_MAX, conflict } from '@physalis/contracts';
import { CHUNK_TEXT_MAX as DB_CHUNK_TEXT_MAX, chunks, embeddingSpaces, items, projectionState } from '@physalis/db';
import {
  createCoreFixture,
  createFakeEmbeddingPort,
  FAKE_CLOUD_SPACE,
  FAKE_LOCAL_SPACE,
  fakeVector,
  holdLock,
  insertChunkRow,
  openTestDb,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type FakeEmbeddingPort,
  type TestDb,
} from '@physalis/testing';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chunkDoc } from '../domain/chunking.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import type { EmbeddingPort } from './embedding-port.ts';
import { indexItem, isIndexingStale } from './indexing.ts';
import type { JobLog } from '../../../queue/index.ts';
import { reindexWorkspace, staleItems, SWEEP_BATCH_SIZE, workspacesToReindex } from './reindex.ts';
import { syncEmbeddingSpaces } from './embedding-spaces.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Indexing workspace');
});

const key = () => `k-${randomUUID()}`;

async function newTask(title = 'Review contract', descriptionMd = 'Read the clauses.') {
  const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title, descriptionMd }, key());
  return response;
}

async function newDoc(contentMd: string, title = 'Index doc') {
  const { response } = await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId }, contentMd }, key());
  return response;
}

async function setProjection(docId: string, projectionMd: string) {
  await testDb.pool.query('UPDATE docs SET projection_md = $1, projection_revision = projection_revision + 1 WHERE item_id = $2', [projectionMd, docId]);
}

async function chunkRows(itemId: string) {
  return testDb.db
    .select({
      id: chunks.id,
      ordinal: chunks.ordinal,
      generation: chunks.generation,
      sourceRevision: chunks.sourceRevision,
      spaceId: chunks.embeddingSpaceId,
      embedding: chunks.embedding,
      text: chunks.text,
      hash: chunks.embeddedTextHash,
      traceId: chunks.traceId,
      metadata: chunks.metadata,
      tsvEmpty: sql<boolean>`${chunks.tsv} = ''::tsvector`,
    })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, fx.workspaceId), eq(chunks.itemId, itemId)))
    .orderBy(asc(chunks.generation), asc(chunks.ordinal));
}

async function stateOf(itemId: string) {
  const [row] = await testDb.db
    .select()
    .from(projectionState)
    .where(and(eq(projectionState.workspaceId, fx.workspaceId), eq(projectionState.itemId, itemId)));
  return row;
}

async function spaceRows() {
  return testDb.db
    .select({ id: embeddingSpaces.id, provider: embeddingSpaces.provider, model: embeddingSpaces.model, retiredAt: embeddingSpaces.retiredAt })
    .from(embeddingSpaces)
    .where(eq(embeddingSpaces.workspaceId, fx.workspaceId))
    .orderBy(asc(embeddingSpaces.createdAt), asc(embeddingSpaces.model));
}

async function spaceIdOf(model: string): Promise<string | undefined> {
  return (await spaceRows()).find((row) => row.model === model)?.id;
}

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

function withBefore(port: FakeEmbeddingPort, before: (call: number) => Promise<void>): EmbeddingPort {
  let call = 0;
  return {
    spaces: port.spaces,
    embed: async (texts, space, scope) => {
      await before(call++);
      return port.embed(texts, space, scope);
    },
  };
}

const CLOUD_ONLY = { local: null } as const;

describe('[core:chunk-cap-same-as-database] chunk text cap', () => {
  it('[core:chunk-cap-same-as-database] the contract\'s CHUNK_TEXT_MAX is the database\'s', () => {
    expect(CONTRACT_CHUNK_TEXT_MAX).toBe(DB_CHUNK_TEXT_MAX);
  });
});

describe('[core:indexing-no-provider] indexing with no configured space', () => {
  it('[core:indexing-no-provider] with no port, the chunks come out with text and tsv, with no vector and no row in embedding_spaces', async () => {
    const task = await newTask();
    await testDb.pool.query("UPDATE tasks SET due_at = '2026-11-20T15:00:00Z' WHERE item_id = $1", [task.id]);

    expect(await indexItem(testDb.db, fx.workspaceId, task.id)).toBe('published');

    const rows = await chunkRows(task.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ordinal: 0, generation: 1, sourceRevision: task.revision, spaceId: null, embedding: null, traceId: null, tsvEmpty: false });
    expect(rows[0]?.text.startsWith(`Task ${task.ref} · `)).toBe(true);
    expect(rows[0]?.metadata).toMatchObject({ kind: 'task', ref: task.ref, spaceId: fx.spaceId, listId: fx.listId, dueAt: '2026-11-20T15:00:00.000Z', preparation: 2 });
    expect(await spaceRows()).toEqual([]);
    expect(await stateOf(task.id)).toMatchObject({ publishedRevision: task.revision, publishedGeneration: 1, desiredGeneration: 1 });
  });

  it('[core:indexing-no-provider] with the port and no spaces (provider unavailable), there is also no vector and no space', async () => {
    const task = await newTask();
    const port = createFakeEmbeddingPort({ cloud: null, local: null });
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: port })).toBe('published');
    expect((await chunkRows(task.id))[0]?.embedding).toBeNull();
    expect(port.attempts()).toBe(0);
    expect(await spaceRows()).toEqual([]);
    const result = await reindexWorkspace(testDb.db, fx.workspaceId, { log: collectingLog() });
    expect(result).toEqual({ stale: 0, outcomes: [] });
  });

  it('[core:indexing-no-provider] a missing, deleted, archived or other-type item is discarded', async () => {
    const task = await newTask();
    expect(await isIndexingStale(testDb.db, fx.workspaceId, task.id)).toBe(false);
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [task.id]);
    expect(await isIndexingStale(testDb.db, fx.workspaceId, task.id)).toBe(true);
    expect(await indexItem(testDb.db, fx.workspaceId, task.id)).toBe('discarded');
    expect(await indexItem(testDb.db, fx.workspaceId, randomUUID())).toBe('discarded');
    expect(await chunkRows(task.id)).toEqual([]);
  });
});

describe('[core:publishing-repeat-no-op] repeated publication', () => {
  it('[core:publishing-repeat-no-op] repeating the job returns unchanged, with no provider call and no new row', async () => {
    const task = await newTask();
    const port = createFakeEmbeddingPort(CLOUD_ONLY);
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: port })).toBe('published');
    const before = await chunkRows(task.id);
    expect(before[0]?.embedding?.map((value) => Math.round(value * 1000))).toEqual(fakeVector(before[0]?.text ?? '', FAKE_CLOUD_SPACE.dimension).map((value) => Math.round(value * 1000)));
    expect(before[0]?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]?.scope).toEqual({ context: { workspaceId: fx.workspaceId, actorId: fx.actorId }, spaceIds: [fx.spaceId] });

    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: port })).toBe('unchanged');
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: port })).toBe('unchanged');
    expect(port.calls).toHaveLength(1);
    expect(await chunkRows(task.id)).toEqual(before);
  });
});

describe('[core:vector-reuse] vector reuse', () => {
  const sections = ['# One', 'u'.repeat(300), '# Two', 'd'.repeat(300), '# Three', 't'.repeat(300)];

  it('[core:vector-reuse] editing one section sends only the changed chunk to the provider', async () => {
    const doc = await newDoc(sections.join('\n\n'));
    const port = createFakeEmbeddingPort(CLOUD_ONLY);
    expect(await indexItem(testDb.db, fx.workspaceId, doc.id, { embedding: port })).toBe('published');
    expect(port.calls[0]?.texts).toHaveLength(3);
    const before = await chunkRows(doc.id);

    await setProjection(doc.id, [...sections.slice(0, 3), `${'d'.repeat(300)} more`, ...sections.slice(4)].join('\n\n'));
    expect(await indexItem(testDb.db, fx.workspaceId, doc.id, { embedding: port })).toBe('published');
    expect(port.calls).toHaveLength(2);
    expect(port.calls[1]?.texts).toHaveLength(1);
    expect(port.calls[1]?.texts[0]).toContain('more');
    const after = await chunkRows(doc.id);
    expect(after.map((row) => row.hash)).toEqual([before[0]?.hash, expect.not.stringMatching(before[1]?.hash ?? ''), before[2]?.hash]);
    expect(after[0]?.embedding).toEqual(before[0]?.embedding);
  });

  it('[core:vector-reuse] the same text embedded in the same space reuses the vector of another item', async () => {
    const source = await newDoc(sections.join('\n\n'), 'Source');
    const port = createFakeEmbeddingPort(CLOUD_ONLY);
    await indexItem(testDb.db, fx.workspaceId, source.id, { embedding: port });
    const spaceId = await spaceIdOf(FAKE_CLOUD_SPACE.model);

    const target = await newDoc('# Only\n\n' + 's'.repeat(300), 'Destination');
    const [expected] = chunkDoc({ kind: 'doc', ref: target.ref, title: 'Destination', projectionMd: '# Only\n\n' + 's'.repeat(300), serializerVersion: 1, spaceId: fx.spaceId });
    const planted = Array.from({ length: FAKE_CLOUD_SPACE.dimension }, (_, i) => i / 100);
    await insertChunkRow(testDb.db, {
      workspaceId: fx.workspaceId,
      itemId: source.id,
      embeddingSpaceId: spaceId,
      embeddingDimension: FAKE_CLOUD_SPACE.dimension,
      embedding: planted,
      sourceRevision: 1,
      generation: 1,
      ordinal: 99,
      text: expected?.text ?? '',
      embeddedTextHash: expected?.embeddedTextHash ?? '',
      tokenCount: 1,
      traceId: 'a'.repeat(32),
    });

    expect(await indexItem(testDb.db, fx.workspaceId, target.id, { embedding: port })).toBe('published');
    expect(port.calls).toHaveLength(1);
    const rows = await chunkRows(target.id);
    expect(rows[0]?.embedding?.map((value) => Math.round(value * 100))).toEqual(planted.map((value) => Math.round(value * 100)));
  });
});

describe('[core:publishing-discards-stale] a delayed capture\'s publication', () => {
  async function expectDiscarded(mutate: (taskId: string, revision: number) => Promise<void>, published = false) {
    const task = await newTask();
    const port = createFakeEmbeddingPort(CLOUD_ONLY);
    if (published) {
      await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: port });
      await testDb.pool.query("UPDATE tasks SET description_md = 'Other description' WHERE item_id = $1", [task.id]);
    }
    const before = await chunkRows(task.id);
    const stateBefore = await stateOf(task.id);
    const racing = withBefore(port, async (call) => {
      if (call === 0) await mutate(task.id, task.revision);
    });
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: racing })).toBe('discarded');
    expect(await chunkRows(task.id)).toEqual(before);
    const stateAfter = await stateOf(task.id);
    expect(stateAfter?.inputsHash ?? null).toBe(stateBefore?.inputsHash ?? null);
    expect(stateAfter?.publishedAt ?? null).toEqual(stateBefore?.publishedAt ?? null);
  }

  it('[core:publishing-discards-stale] an edit between the capture and the publication', async () => {
    await expectDiscarded(async (taskId, revision) => {
      await core.updateTask(fx.ctx, { taskId, expectedRevision: revision, changes: { title: 'New title' } }, key());
    });
  });

  it('[core:publishing-discards-stale] a new comment between the capture and the publication', async () => {
    await expectDiscarded(async (taskId) => {
      await core.addComment(fx.ctx, taskId, { bodyMd: 'Comment in the middle' }, key());
    });
  });

  it('[core:publishing-discards-stale] a desired generation that goes up between the capture and the publication', async () => {
    await expectDiscarded(async (taskId) => {
      await testDb.pool.query('UPDATE projection_state SET desired_generation = desired_generation + 1 WHERE item_id = $1', [taskId]);
    }, true);
  });

  it('[core:publishing-discards-stale] a retired space between the capture and the publication', async () => {
    await expectDiscarded(async () => {
      await testDb.pool.query('UPDATE embedding_spaces SET retired_at = now() WHERE workspace_id = $1', [fx.workspaceId]);
    });
  });
});

describe('[core:publishing-atomic-swap] atomic swap of the set', () => {
  it('[core:publishing-atomic-swap] another connection only sees the old set until the commit', async () => {
    const task = await newTask();
    await indexItem(testDb.db, fx.workspaceId, task.id);
    const before = await chunkRows(task.id);
    await testDb.pool.query("UPDATE tasks SET description_md = 'New text' WHERE item_id = $1", [task.id]);

    const lock = await holdLock(testDb.db, (tx) => tx.select({ id: items.id }).from(items).where(eq(items.id, task.id)).for('update'));
    const running = indexItem(testDb.db, fx.workspaceId, task.id);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= 1, { timeoutMs: 10_000, description: 'the publication waiting for the item lock' });
    expect(await chunkRows(task.id)).toEqual(before);
    await lock.release();
    expect(await running).toBe('published');
    const after = await chunkRows(task.id);
    expect(after).toHaveLength(1);
    expect(after[0]?.text).toContain('New text');
  });

  it('[core:publishing-atomic-swap] a failure in the middle undoes chunks and state together', async () => {
    const task = await newTask();
    const good = createFakeEmbeddingPort(CLOUD_ONLY);
    await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: good });
    const before = await chunkRows(task.id);
    const stateBefore = await stateOf(task.id);
    await testDb.pool.query("UPDATE tasks SET description_md = 'Text with failure' WHERE item_id = $1", [task.id]);

    const wrong: EmbeddingPort = {
      spaces: good.spaces,
      embed: (texts) => Promise.resolve(texts.map((text) => fakeVector(text, FAKE_CLOUD_SPACE.dimension + 1))),
    };
    await expect(indexItem(testDb.db, fx.workspaceId, task.id, { embedding: wrong })).rejects.toBeInstanceOf(PersistenceError);
    expect(await chunkRows(task.id)).toEqual(before);
    expect(await stateOf(task.id)).toEqual(stateBefore);
  });
});

describe('[core:concurrent-publishing] concurrent publications', () => {
  it('[core:concurrent-publishing] two jobs for the same item at the same time leave a single set, with no duplicate ordinal', async () => {
    const doc = await newDoc(['# A', 'a'.repeat(300), '# B', 'b'.repeat(300)].join('\n\n'));
    const port = createFakeEmbeddingPort(CLOUD_ONLY);
    const lock = await holdLock(testDb.db, (tx) => tx.select({ id: items.id }).from(items).where(eq(items.id, doc.id)).for('update'));
    const first = indexItem(testDb.db, fx.workspaceId, doc.id, { embedding: port });
    const second = indexItem(testDb.db, fx.workspaceId, doc.id, { embedding: port });
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 2, {
      timeoutMs: 10_000,
      description: 'the two publications waiting for the item lock',
    });
    await lock.release();
    expect([await first, await second].sort()).toEqual(['published', 'unchanged']);
    const rows = await chunkRows(doc.id);
    expect(rows.map((row) => row.ordinal)).toEqual([0, 1]);
    expect(new Set(rows.map((row) => row.generation))).toEqual(new Set([1]));
  });
});

describe('[core:reindexing-by-generation] reindexing by generation', () => {
  const OTHER_CLOUD = { provider: 'fake', model: 'fake-embedding-new', dimension: 32 };

  it('[core:reindexing-by-generation] changing the space retires the old one, bumps the generation and reindexes everything in the new one, including the middle edit', async () => {
    const first = await newTask('First');
    const second = await newTask('Second');
    const doc = await newDoc('# Doc\n\n' + 'x'.repeat(300));
    const oldPort = createFakeEmbeddingPort(CLOUD_ONLY);
    const log = collectingLog();
    const round1 = await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: oldPort, log });
    expect(round1.outcomes).toEqual(['published', 'published', 'published']);
    const oldId = await spaceIdOf(FAKE_CLOUD_SPACE.model);
    for (const item of [first, second, doc]) expect((await chunkRows(item.id)).every((row) => row.spaceId === oldId)).toBe(true);
    expect(await staleItems(testDb.db, fx.workspaceId, { cloudId: oldId ?? null, localId: null, changed: false })).toEqual([]);

    const newPort = createFakeEmbeddingPort({ cloud: OTHER_CLOUD, local: null });
    const firstIsEdited = withBefore(newPort, async (call) => {
      if (call === 0) await core.updateTask(fx.ctx, { taskId: first.id, expectedRevision: first.revision, changes: { title: 'First edited' } }, key());
    });
    await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: firstIsEdited, log });
    const spaces = await spaceRows();
    expect(spaces.find((row) => row.model === FAKE_CLOUD_SPACE.model)?.retiredAt).toBeInstanceOf(Date);
    expect(spaces.find((row) => row.model === OTHER_CLOUD.model)?.retiredAt).toBeNull();
    const newId = await spaceIdOf(OTHER_CLOUD.model);
    expect((await stateOf(second.id))?.desiredGeneration).toBe(2);

    await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: newPort, log });
    for (const item of [first, second, doc]) {
      const rows = await chunkRows(item.id);
      expect(rows.every((row) => row.spaceId === newId && row.generation === 2 && row.embedding?.length === 32)).toBe(true);
      expect(await stateOf(item.id)).toMatchObject({ publishedGeneration: 2, desiredGeneration: 2 });
    }
    expect((await chunkRows(first.id))[0]?.text).toContain('First edited');
    expect(await staleItems(testDb.db, fx.workspaceId, { cloudId: newId ?? null, localId: null, changed: false })).toEqual([]);

    expect(await indexItem(testDb.db, fx.workspaceId, second.id, { embedding: oldPort })).toBe('discarded');
    expect((await chunkRows(second.id)).every((row) => row.spaceId === newId)).toBe(true);

    const back = await syncEmbeddingSpaces(testDb.db, fx.workspaceId, oldPort.spaces);
    expect(back).toEqual({ cloudId: oldId, localId: null, changed: true });
    expect((await stateOf(second.id))?.desiredGeneration).toBe(3);
    expect(await syncEmbeddingSpaces(testDb.db, fx.workspaceId, oldPort.spaces)).toEqual({ cloudId: oldId, localId: null, changed: false });
  });
});

describe('[core:sweep-converges] the sweep converges', () => {
  it('[core:sweep-converges] a revision bumped without changing the hash, and a created and deleted comment, leave the sweep after a job, with no new chunk', async () => {
    const task = await newTask();
    await indexItem(testDb.db, fx.workspaceId, task.id);
    const before = await chunkRows(task.id);
    const none = { cloudId: null, localId: null, changed: false };
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([]);

    const { response } = await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, changes: { estimateMinutes: 30 } }, key());
    const comment = await core.addComment(fx.ctx, task.id, { bodyMd: 'Soon deleted' }, key());
    await core.deleteComment(fx.ctx, task.id, comment.response.id, key());
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([task.id]);

    expect(await indexItem(testDb.db, fx.workspaceId, task.id)).toBe('unchanged');
    expect(await chunkRows(task.id)).toEqual(before);
    expect((await stateOf(task.id))?.publishedRevision).toBe(response.revision);
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([]);
  });

  it('[core:sweep-converges] a created and deleted comment, with no new revision, advances only published_at', async () => {
    const task = await newTask();
    await indexItem(testDb.db, fx.workspaceId, task.id);
    const before = await stateOf(task.id);
    const none = { cloudId: null, localId: null, changed: false };
    const comment = await core.addComment(fx.ctx, task.id, { bodyMd: 'Some logo' }, key());
    await core.deleteComment(fx.ctx, task.id, comment.response.id, key());
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([task.id]);
    expect(await indexItem(testDb.db, fx.workspaceId, task.id)).toBe('unchanged');
    const after = await stateOf(task.id);
    expect(after?.publishedRevision).toBe(before?.publishedRevision);
    expect(after?.inputsHash).toBe(before?.inputsHash);
    expect(after?.publishedAt?.getTime()).toBeGreaterThan(before?.publishedAt?.getTime() ?? 0);
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([]);
  });

  it('[core:sweep-converges] a round publishes up to 25 and the next one sweeps the following ones', async () => {
    const created: string[] = [];
    for (let i = 0; i < SWEEP_BATCH_SIZE + 2; i += 1) created.push((await newTask(`Task ${String(i)}`)).id);
    const log = collectingLog();
    const round1 = await reindexWorkspace(testDb.db, fx.workspaceId, { log });
    expect(round1).toMatchObject({ stale: SWEEP_BATCH_SIZE });
    const round2 = await reindexWorkspace(testDb.db, fx.workspaceId, { log });
    expect(round2.outcomes).toEqual(['published', 'published']);
    expect((await reindexWorkspace(testDb.db, fx.workspaceId, { log })).stale).toBe(0);
    expect(await workspacesToReindex(testDb.db)).toContain(fx.workspaceId);
  });

  it('[core:sweep-converges] a doc with a new projection in the item\'s same revision stays delayed until it is published; renaming too', async () => {
    const doc = await newDoc('First text');
    await indexItem(testDb.db, fx.workspaceId, doc.id);
    const none = { cloudId: null, localId: null, changed: false };
    const [item] = await testDb.db.select({ revision: items.revision }).from(items).where(eq(items.id, doc.id));
    await setProjection(doc.id, 'New text of the projection');
    const [same] = await testDb.db.select({ revision: items.revision }).from(items).where(eq(items.id, doc.id));
    expect(same?.revision).toBe(item?.revision);
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([doc.id]);
    expect(await indexItem(testDb.db, fx.workspaceId, doc.id)).toBe('published');
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([]);

    await core.renameDoc(fx.ctx, doc.id, { title: 'Doc renamed' }, key());
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([doc.id]);
    expect(await indexItem(testDb.db, fx.workspaceId, doc.id)).toBe('published');
    expect((await chunkRows(doc.id))[0]?.text).toContain('Doc renamed');
    expect(await staleItems(testDb.db, fx.workspaceId, none)).toEqual([]);
  });
});

describe('[core:local-only-never-cloud] "Local only" space', () => {
  async function setLocalOnly() {
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
  }

  it('[core:local-only-never-cloud] an item in a local_only space goes to the local space, or comes out with no vector; never to the cloud', async () => {
    await setLocalOnly();
    const task = await newTask();
    const both = createFakeEmbeddingPort();
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: both })).toBe('published');
    expect(both.calls.map((call) => call.space)).toEqual([FAKE_LOCAL_SPACE]);
    expect((await chunkRows(task.id))[0]?.spaceId).toBe(await spaceIdOf(FAKE_LOCAL_SPACE.model));

    const other = await newTask('Other');
    const cloudOnly = createFakeEmbeddingPort(CLOUD_ONLY);
    expect(await indexItem(testDb.db, fx.workspaceId, other.id, { embedding: cloudOnly })).toBe('published');
    expect(cloudOnly.attempts()).toBe(0);
    expect((await chunkRows(other.id))[0]?.embedding).toBeNull();
  });

  it('[core:local-only-never-cloud] becoming local_only makes the item with a cloud vector fall behind, and the sweep takes it to the local one', async () => {
    const task = await newTask();
    const port = createFakeEmbeddingPort();
    const log = collectingLog();
    await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: port, log });
    const cloudId = await spaceIdOf(FAKE_CLOUD_SPACE.model);
    const localId = await spaceIdOf(FAKE_LOCAL_SPACE.model);
    expect((await chunkRows(task.id))[0]?.spaceId).toBe(cloudId);

    await setLocalOnly();
    const synced = { cloudId: cloudId ?? null, localId: localId ?? null, changed: false };
    expect(await staleItems(testDb.db, fx.workspaceId, synced)).toEqual([task.id]);
    await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: port, log });
    expect((await chunkRows(task.id))[0]?.spaceId).toBe(localId);
    expect(port.calls.at(-1)?.space).toEqual(FAKE_LOCAL_SPACE);
    expect(await staleItems(testDb.db, fx.workspaceId, synced)).toEqual([]);
  });

  it('[core:local-only-never-cloud] the ai_policy_local_only refusal redoes the choice once and, if it persists, throws', async () => {
    const task = await newTask();
    const once = createFakeEmbeddingPort({ fail: (_call, index) => (index === 0 ? new DomainFailure(conflict('ai_policy_local_only')) : undefined) });
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: once })).toBe('published');
    expect(once.attempts()).toBe(2);

    const other = await newTask('Other');
    const always = createFakeEmbeddingPort({ fail: () => new DomainFailure(conflict('ai_policy_local_only')) });
    await expect(indexItem(testDb.db, fx.workspaceId, other.id, { embedding: always })).rejects.toBeInstanceOf(DomainFailure);
    expect(always.attempts()).toBe(2);
    expect(await chunkRows(other.id)).toEqual([]);
  });

  it('[core:local-only-never-cloud] a budget refusal postpones without throwing; a provider failure throws; the sweep stops at the first error', async () => {
    const task = await newTask();
    const budget = createFakeEmbeddingPort({ fail: () => new DomainFailure(conflict('ai_daily_limit')) });
    expect(await indexItem(testDb.db, fx.workspaceId, task.id, { embedding: budget })).toBe('deferred');
    expect(await chunkRows(task.id)).toEqual([]);
    const log = collectingLog();
    expect((await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: budget, log })).outcomes).toEqual(['deferred']);

    class ProviderDown extends Error {
      readonly code = 'provider_error';
    }
    const coded = createFakeEmbeddingPort({ fail: () => new ProviderDown('out of service') });
    await expect(indexItem(testDb.db, fx.workspaceId, task.id, { embedding: coded })).rejects.toBeInstanceOf(ProviderDown);
    await newTask('Second');
    const result = await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: coded, log });
    expect(result).toMatchObject({ stale: 2, outcomes: [] });
    expect(coded.attempts()).toBe(2);
    expect(log.lines).toEqual([{ level: 'warn', message: 'indexing sweep stopped', job_queue: 'reindex', error_code: 'provider_error' }]);

    const plain = createFakeEmbeddingPort({ fail: () => 'no class' });
    await reindexWorkspace(testDb.db, fx.workspaceId, { embedding: plain, log });
    expect(log.lines.at(-1)).toMatchObject({ error_code: 'Error' });
    expect(JSON.stringify(log.lines)).not.toContain('out of service');
  });
});

describe('stable order of the text hash', () => {
  it('the recorded hash is the sha256 of the chunk\'s text', async () => {
    const task = await newTask();
    await indexItem(testDb.db, fx.workspaceId, task.id);
    const [row] = await chunkRows(task.id);
    expect(row?.hash).toBe(createHash('sha256').update(row?.text ?? '', 'utf8').digest('hex'));
  });
});
