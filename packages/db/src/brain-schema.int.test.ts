import {
  createBrainChatScope,
  createEmbeddingSpace,
  createProjectionState,
  createWorkspace,
  expectPostgresRefusal,
  insertChunkRow,
  insertItemRow,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate.ts';
import { chunks, embeddingSpaces, projectionState } from './schema/index.ts';

let testDb: TestDb;
let empty: TestDb;
let scope: BrainChatScope;

beforeAll(async () => {
  testDb = await openTestDb();
  empty = await openTestDb({ template: 'template0' });
  scope = await createBrainChatScope(testDb.db);
});

afterAll(async () => {
  await empty.dispose();
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, uniqueViolation, foreignKeyViolation, restrictViolation } = PG_ERROR;
const hex = (bytes: number) => randomBytes(bytes).toString('hex');

const newItem = () => insertItemRow(db(), { workspaceId: scope.workspaceId, authorActorId: scope.actorId });

const embedded = (itemId: string, overrides: Partial<Parameters<typeof insertChunkRow>[1]> = {}) =>
  insertChunkRow(db(), {
    workspaceId: scope.workspaceId,
    itemId,
    embeddingSpaceId: scope.spaceId,
    embeddingDimension: 3,
    embedding: [1, 2, 3],
    traceId: hex(16),
    ...overrides,
  });

async function extensionCount(target: TestDb): Promise<number> {
  const result = await target.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'vector'`);
  return result.rows[0]?.n ?? 0;
}

describe('vector extension', () => {
  it('[db:vector-extension-migrated] the migration creates the extension in an empty database and running it again has no effect', async () => {
    expect(await extensionCount(empty)).toBe(0);

    await migrate(empty);

    expect(await extensionCount(empty)).toBe(1);
    await expect(migrate(empty)).resolves.toBeUndefined();
    expect(await extensionCount(empty)).toBe(1);
    const column = await empty.pool.query<{ type: string }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a WHERE a.attrelid = 'public.chunks'::regclass AND a.attname = 'embedding'`,
    );
    expect(column.rows).toEqual([{ type: 'vector' }]);
  });

  it('[db:vector-round-trip] the number[] written by Drizzle comes back equal, with different dimensions in the same column; NaN and infinity are refused', async () => {
    const wide = await createEmbeddingSpace(db(), { workspaceId: scope.workspaceId, dimension: 5 });
    const item = await newItem();
    const narrowVector = [0.25, -0.5, 1.5];
    const wideVector = [1, -2, 3.5, 100.125, 0];
    const narrow = await embedded(item.id, { embedding: narrowVector });
    const long = await embedded(item.id, { embeddingSpaceId: wide.id, embeddingDimension: 5, embedding: wideVector });

    const rows = await db().select({ id: chunks.id, embedding: chunks.embedding }).from(chunks).where(eq(chunks.itemId, item.id));

    expect(rows.find((row) => row.id === narrow.id)?.embedding).toEqual(narrowVector);
    expect(rows.find((row) => row.id === long.id)?.embedding).toEqual(wideVector);
    const dims = await testDb.pool.query<{ dims: number }>(`SELECT vector_dims(embedding) AS dims FROM chunks WHERE item_id = $1 ORDER BY 1`, [item.id]);
    expect(dims.rows.map((row) => row.dims)).toEqual([3, 5]);

    for (const [bad, reason] of [
      [Number.NaN, 'NaN not allowed'],
      [Number.POSITIVE_INFINITY, 'infinite value not allowed'],
      [Number.NEGATIVE_INFINITY, 'infinite value not allowed'],
    ] as const) {
      const error = await expectPostgresRefusal(embedded(item.id, { embedding: [1, bad, 3] }), { code: '22000' });
      expect(error.message).toContain(reason);
    }
  });
});

describe('embedding space', () => {
  it('[db:embedding-space-identity] the same identity twice is refused; another provider, model, dimension, preparation, metric or workspace gets in', async () => {
    const base = { workspaceId: scope.workspaceId, provider: 'fake', model: 'model-of-identity', dimension: 3, preparationVersion: 1, metric: 'cosine' } as const;
    await createEmbeddingSpace(db(), base);

    await expectPostgresRefusal(createEmbeddingSpace(db(), base), { code: uniqueViolation, constraint: 'embedding_spaces_identity_unique' });

    const other = await createWorkspace(db());
    for (const variation of [
      { provider: 'other' },
      { model: 'other-model' },
      { dimension: 4 },
      { preparationVersion: 2 },
      { metric: 'l2' },
      { metric: 'inner_product' },
      { workspaceId: other.id },
    ] as const) {
      await expect(createEmbeddingSpace(db(), { ...base, ...variation })).resolves.toBeDefined();
    }
  });

  it('[db:embedding-space-identity] the dimension goes from 1 to 16000, and retirement does not come before creation', async () => {
    const workspaceId = scope.workspaceId;
    for (const dimension of [0, -1, 16001]) {
      await expectPostgresRefusal(createEmbeddingSpace(db(), { workspaceId, dimension }), {
        code: checkViolation,
        constraint: 'embedding_spaces_dimension_check',
      });
    }
    await expect(createEmbeddingSpace(db(), { workspaceId, dimension: 1 })).resolves.toBeDefined();
    await expect(createEmbeddingSpace(db(), { workspaceId, dimension: 16000 })).resolves.toBeDefined();

    await expectPostgresRefusal(createEmbeddingSpace(db(), { workspaceId, retiredAt: new Date(Date.now() - 86_400_000) }), {
      code: checkViolation,
      constraint: 'embedding_spaces_retired_check',
    });
    await expect(createEmbeddingSpace(db(), { workspaceId, retiredAt: new Date(Date.now() + 86_400_000) })).resolves.toBeDefined();

    await expectPostgresRefusal(createEmbeddingSpace(db(), { workspaceId, preparationVersion: 0 }), {
      code: checkViolation,
      constraint: 'embedding_spaces_preparation_check',
    });
    await expectPostgresRefusal(createEmbeddingSpace(db(), { workspaceId, provider: 'Fake Provider' }), {
      code: checkViolation,
      constraint: 'embedding_spaces_provider_check',
    });
    await expectPostgresRefusal(createEmbeddingSpace(db(), { workspaceId, model: ' with space' }), {
      code: checkViolation,
      constraint: 'embedding_spaces_model_check',
    });
  });

  it('[db:embedding-space-identity] changing the provider, model, dimension, preparation or metric is refused by the trigger, and retired_at may change', async () => {
    const space = await createEmbeddingSpace(db(), { workspaceId: scope.workspaceId });
    const where = and(eq(embeddingSpaces.workspaceId, space.workspaceId), eq(embeddingSpaces.id, space.id));

    for (const change of [
      { provider: 'other' },
      { model: 'model-swapped' },
      { dimension: 4 },
      { preparationVersion: 2 },
      { metric: 'l2' },
    ] as const) {
      await expectPostgresRefusal(db().update(embeddingSpaces).set(change).where(where), { code: restrictViolation });
    }
    await expect(db().update(embeddingSpaces).set({ provider: space.provider, model: space.model }).where(where)).resolves.toBeDefined();

    const retiredAt = new Date(Date.now() + 60_000);
    await db().update(embeddingSpaces).set({ retiredAt }).where(where);
    const [after] = await db().select().from(embeddingSpaces).where(where);
    expect(after).toMatchObject({ provider: space.provider, model: space.model, dimension: 3, preparationVersion: 1, metric: 'cosine' });
    expect(after?.retiredAt?.getTime()).toBe(retiredAt.getTime());
  });
});

describe('chunks', () => {
  it('[db:chunk-embedding-dimension] a vector of a dimension different from the space\'s, a vector without a space, a space without a vector and a vector without trace_id are refused; the chunk without a vector gets in', async () => {
    const item = await newItem();

    await expectPostgresRefusal(embedded(item.id, { embedding: [1, 2] }), { code: checkViolation, constraint: 'chunks_embedding_dims_check' });
    await expectPostgresRefusal(embedded(item.id, { embedding: [1, 2], embeddingDimension: 2 }), {
      code: foreignKeyViolation,
      constraint: 'chunks_space_fk',
    });
    await expectPostgresRefusal(insertChunkRow(db(), { workspaceId: scope.workspaceId, itemId: item.id, embedding: [1, 2, 3], traceId: hex(16) }), {
      code: checkViolation,
      constraint: 'chunks_embedding_check',
    });
    await expectPostgresRefusal(
      insertChunkRow(db(), { workspaceId: scope.workspaceId, itemId: item.id, embeddingSpaceId: scope.spaceId, embeddingDimension: 3 }),
      { code: checkViolation, constraint: 'chunks_embedding_check' },
    );
    await expectPostgresRefusal(insertChunkRow(db(), { workspaceId: scope.workspaceId, itemId: item.id, embeddingSpaceId: scope.spaceId }), {
      code: checkViolation,
      constraint: 'chunks_embedding_check',
    });
    await expectPostgresRefusal(embedded(item.id, { traceId: null }), { code: checkViolation, constraint: 'chunks_embedding_trace_check' });
    await expectPostgresRefusal(embedded(item.id, { traceId: 'not hex' }), { code: checkViolation, constraint: 'chunks_trace_check' });

    await expect(insertChunkRow(db(), { workspaceId: scope.workspaceId, itemId: item.id })).resolves.toMatchObject({
      embedding: null,
      embeddingSpaceId: null,
      embeddingDimension: null,
      traceId: null,
    });
    await expect(embedded(item.id)).resolves.toMatchObject({ embedding: [1, 2, 3], embeddingDimension: 3 });
  });

  it('[db:chunk-generation] different generations of the same item and order coexist; the same (item, generation, order) is refused; the column limits apply', async () => {
    const item = await newItem();
    const at = (generation: number, ordinal: number, extra: Partial<Parameters<typeof insertChunkRow>[1]> = {}) =>
      insertChunkRow(db(), { workspaceId: scope.workspaceId, itemId: item.id, generation, ordinal, ...extra });
    await at(1, 0);
    await expect(at(2, 0)).resolves.toBeDefined();
    await expect(at(1, 1)).resolves.toBeDefined();

    await expectPostgresRefusal(at(1, 0), { code: uniqueViolation, constraint: 'chunks_item_generation_ordinal_unique' });
    await expectPostgresRefusal(at(0, 5), { code: checkViolation, constraint: 'chunks_generation_check' });
    await expectPostgresRefusal(at(1, -1), { code: checkViolation, constraint: 'chunks_ordinal_check' });
    await expectPostgresRefusal(at(1, 7, { sourceRevision: 0 }), { code: checkViolation, constraint: 'chunks_source_revision_check' });
    await expectPostgresRefusal(at(1, 7, { tokenCount: -1 }), { code: checkViolation, constraint: 'chunks_token_count_check' });
    for (const embeddedTextHash of ['xyz', 'A'.repeat(64), hex(31), `${hex(32)}0`]) {
      await expectPostgresRefusal(at(1, 7, { embeddedTextHash }), { code: checkViolation, constraint: 'chunks_embedded_text_hash_check' });
    }
    for (const text of ['', '   \n\t', 'a'.repeat(60001)]) {
      await expectPostgresRefusal(at(1, 7, { text }), { code: checkViolation, constraint: 'chunks_text_check' });
    }
    await expect(at(1, 7, { text: 'a'.repeat(60000) })).resolves.toBeDefined();
    await expect(at(1, 8, { text: ' with space at the ends\n' })).resolves.toBeDefined();
    for (const metadata of [[], 'text', 3, null]) {
      await expectPostgresRefusal(at(1, 9, { metadata }), { code: metadata === null ? PG_ERROR.notNullViolation : checkViolation });
    }
    await expect(at(1, 9, { metadata: { status: 'open', priority: 'high' } })).resolves.toMatchObject({ metadata: { status: 'open', priority: 'high' } });
    const [defaults] = await db().select().from(chunks).where(and(eq(chunks.itemId, item.id), eq(chunks.generation, 2)));
    expect(defaults).toMatchObject({ metadata: {}, tsv: '' });
  });

  it('[db:chunk-swap-by-generation] a generation swap in a single transaction appears whole only after the commit, and a failure in the middle undoes everything', async () => {
    const item = await newItem();
    const workspaceId = scope.workspaceId;
    await db().insert(projectionState).values({
      workspaceId,
      itemId: item.id,
      projection: 'chunks',
      publishedRevision: 1,
      publishedGeneration: 1,
      inputsHash: hex(32),
      publishedAt: new Date(),
    });
    await insertChunkRow(db(), { workspaceId, itemId: item.id, generation: 1, ordinal: 0, text: 'old 0' });
    await insertChunkRow(db(), { workspaceId, itemId: item.id, generation: 1, ordinal: 1, text: 'old 1' });

    const seen = async () => {
      const rows = await testDb.pool.query<{ generation: number; text: string }>(
        'SELECT generation, text FROM chunks WHERE item_id = $1 ORDER BY generation, ordinal',
        [item.id],
      );
      const state = await testDb.pool.query<{ published_generation: number; desired_generation: number }>(
        `SELECT published_generation, desired_generation FROM projection_state WHERE item_id = $1 AND projection = 'chunks'`,
        [item.id],
      );
      return { chunks: rows.rows, state: state.rows };
    };
    const first = { chunks: [{ generation: 1, text: 'old 0' }, { generation: 1, text: 'old 1' }], state: [{ published_generation: 1, desired_generation: 1 }] };
    expect(await seen()).toEqual(first);

    let during: Awaited<ReturnType<typeof seen>> | undefined;
    await db().transaction(async (tx) => {
      await tx.insert(chunks).values([
        { workspaceId, itemId: item.id, generation: 2, ordinal: 0, sourceRevision: 2, text: 'new 0', embeddedTextHash: hex(32), tokenCount: 2 },
        { workspaceId, itemId: item.id, generation: 2, ordinal: 1, sourceRevision: 2, text: 'new 1', embeddedTextHash: hex(32), tokenCount: 2 },
        { workspaceId, itemId: item.id, generation: 2, ordinal: 2, sourceRevision: 2, text: 'new 2', embeddedTextHash: hex(32), tokenCount: 2 },
      ]);
      await tx.delete(chunks).where(and(eq(chunks.workspaceId, workspaceId), eq(chunks.itemId, item.id), eq(chunks.generation, 1)));
      await tx
        .update(projectionState)
        .set({ desiredGeneration: 2, publishedGeneration: 2, publishedRevision: 2, inputsHash: hex(32), publishedAt: new Date() })
        .where(and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, item.id)));
      during = await seen();
    });

    expect(during).toEqual(first);
    expect(await seen()).toEqual({
      chunks: [
        { generation: 2, text: 'new 0' },
        { generation: 2, text: 'new 1' },
        { generation: 2, text: 'new 2' },
      ],
      state: [{ published_generation: 2, desired_generation: 2 }],
    });

    await expectPostgresRefusal(
      db().transaction(async (tx) => {
        await tx.insert(chunks).values({ workspaceId, itemId: item.id, generation: 3, ordinal: 0, sourceRevision: 3, text: 'third', embeddedTextHash: hex(32), tokenCount: 1 });
        await tx.delete(chunks).where(and(eq(chunks.itemId, item.id), eq(chunks.generation, 2)));
        await tx
          .update(projectionState)
          .set({ publishedGeneration: 3 })
          .where(and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, item.id)));
      }),
      { code: checkViolation, constraint: 'projection_state_generation_check' },
    );
    expect((await seen()).chunks.map((row) => row.generation)).toEqual([2, 2, 2]);
    const remaining = await db().select({ text: chunks.text }).from(chunks).where(eq(chunks.itemId, item.id)).orderBy(asc(chunks.ordinal));
    expect(remaining.map((row) => row.text)).toEqual(['new 0', 'new 1', 'new 2']);
  });
});

describe('projection state', () => {
  it('[db:projection-state] one row per (item, projection); the four published columns come together; a generation above the desired one, revision 0 and a hash that is not hex are refused', async () => {
    const item = await newItem();
    const workspaceId = scope.workspaceId;
    const published = { publishedRevision: 1, publishedGeneration: 1, inputsHash: hex(32), publishedAt: new Date() };

    const state = await createProjectionState(db(), { workspaceId, itemId: item.id });
    expect(state).toMatchObject({ projection: 'chunks', desiredGeneration: 1, publishedRevision: null, publishedGeneration: null, inputsHash: null, publishedAt: null });
    await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: item.id }), { code: uniqueViolation, constraint: 'projection_state_pk' });
    await expect(createProjectionState(db(), { workspaceId, itemId: item.id, projection: 'links' })).resolves.toBeDefined();

    const other = await newItem();
    for (const partial of [
      { publishedRevision: 1 },
      { publishedGeneration: 1 },
      { inputsHash: hex(32) },
      { publishedAt: new Date() },
      { publishedRevision: 1, publishedGeneration: 1, inputsHash: hex(32) },
    ]) {
      await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: other.id, ...partial }), {
        code: checkViolation,
        constraint: 'projection_state_published_check',
      });
    }
    await expect(createProjectionState(db(), { workspaceId, itemId: other.id, ...published })).resolves.toMatchObject({ publishedGeneration: 1 });

    await expectPostgresRefusal(
      db().update(projectionState).set({ publishedRevision: 2 }).where(and(eq(projectionState.itemId, item.id), eq(projectionState.projection, 'chunks'))),
      { code: checkViolation, constraint: 'projection_state_published_check' },
    );

    const third = await newItem();
    await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: third.id, ...published, publishedGeneration: 2 }), {
      code: checkViolation,
      constraint: 'projection_state_generation_check',
    });
    await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: third.id, ...published, publishedGeneration: 0 }), {
      code: checkViolation,
      constraint: 'projection_state_generation_check',
    });
    await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: third.id, desiredGeneration: 0 }), {
      code: checkViolation,
      constraint: 'projection_state_generation_check',
    });
    await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: third.id, ...published, publishedRevision: 0 }), {
      code: checkViolation,
      constraint: 'projection_state_revision_check',
    });
    for (const inputsHash of ['xyz', 'A'.repeat(64), hex(31)]) {
      await expectPostgresRefusal(createProjectionState(db(), { workspaceId, itemId: third.id, ...published, inputsHash }), {
        code: checkViolation,
        constraint: 'projection_state_inputs_hash_check',
      });
    }
    await expect(createProjectionState(db(), { workspaceId, itemId: third.id, ...published, publishedGeneration: 2, desiredGeneration: 3 })).resolves.toBeDefined();
  });
});
