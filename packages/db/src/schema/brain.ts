import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import {
  code,
  createdAt,
  hex32,
  hex64,
  primaryId,
  timestampTz,
  trimmedText,
  tsvector,
  vector,
  workspaceId,
} from './columns.ts';
import { embeddingMetric, projectionKind } from './enums.ts';
import { workspaces } from './identity.ts';
import { items } from './items.ts';
import { CHUNK_TEXT_MAX, EMBEDDING_DIMENSION_MAX } from './limits.ts';

export const embeddingSpaces = pgTable(
  'embedding_spaces',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    dimension: integer('dimension').notNull(),
    preparationVersion: integer('preparation_version').notNull(),
    metric: embeddingMetric('metric').notNull(),
    retiredAt: timestampTz('retired_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: 'embedding_spaces_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    unique('embedding_spaces_workspace_id_unique').on(t.workspaceId, t.id),
    unique('embedding_spaces_workspace_id_dimension_unique').on(t.workspaceId, t.id, t.dimension),
    unique('embedding_spaces_identity_unique').on(t.workspaceId, t.provider, t.model, t.dimension, t.preparationVersion, t.metric),
    check('embedding_spaces_provider_check', code(t.provider)),
    check('embedding_spaces_model_check', trimmedText(t.model, 200)),
    check('embedding_spaces_dimension_check', sql`${t.dimension} between 1 and ${sql.raw(String(EMBEDDING_DIMENSION_MAX))}`),
    check('embedding_spaces_preparation_check', sql`${t.preparationVersion} >= 1`),
    check('embedding_spaces_retired_check', sql`${t.retiredAt} >= ${t.createdAt}`),
  ],
);

export const chunks = pgTable(
  'chunks',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    embeddingSpaceId: uuid('embedding_space_id'),
    embeddingDimension: integer('embedding_dimension'),
    embedding: vector('embedding'),
    sourceRevision: integer('source_revision').notNull(),
    generation: integer('generation').notNull(),
    ordinal: integer('ordinal').notNull(),
    text: text('text').notNull(),
    embeddedTextHash: text('embedded_text_hash').notNull(),
    tokenCount: integer('token_count').notNull(),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    tsv: tsvector('tsv').notNull().default(sql`''::tsvector`),
    traceId: text('trace_id'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chunks_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'chunks_space_fk',
      columns: [t.workspaceId, t.embeddingSpaceId, t.embeddingDimension],
      foreignColumns: [embeddingSpaces.workspaceId, embeddingSpaces.id, embeddingSpaces.dimension],
    }),
    unique('chunks_item_generation_ordinal_unique').on(t.workspaceId, t.itemId, t.generation, t.ordinal),
    index('chunks_item_idx').on(t.workspaceId, t.itemId),
    index('chunks_space_idx')
      .on(t.workspaceId, t.embeddingSpaceId)
      .where(sql`${t.embedding} is not null`),
    index('chunks_embedded_hash_idx')
      .on(t.workspaceId, t.embeddingSpaceId, t.embeddedTextHash)
      .where(sql`${t.embedding} is not null`),
    index('chunks_tsv_gin_idx').using('gin', t.tsv),
    check('chunks_embedding_check', sql`num_nonnulls(${t.embeddingSpaceId}, ${t.embeddingDimension}, ${t.embedding}) in (0, 3)`),
    check('chunks_embedding_dims_check', sql`vector_dims(${t.embedding}) = ${t.embeddingDimension}`),
    check('chunks_embedding_trace_check', sql`${t.embedding} is null or ${t.traceId} is not null`),
    check('chunks_source_revision_check', sql`${t.sourceRevision} >= 1`),
    check('chunks_generation_check', sql`${t.generation} >= 1`),
    check('chunks_ordinal_check', sql`${t.ordinal} >= 0`),
    check(
      'chunks_text_check',
      sql`char_length(${t.text}) between 1 and ${sql.raw(String(CHUNK_TEXT_MAX))} and ${t.text} ~ '\\S'`,
    ),
    check('chunks_embedded_text_hash_check', hex64(t.embeddedTextHash)),
    check('chunks_token_count_check', sql`${t.tokenCount} >= 0`),
    check('chunks_metadata_check', sql`jsonb_typeof(${t.metadata}) = 'object'`),
    check('chunks_trace_check', hex32(t.traceId)),
  ],
);

export const projectionState = pgTable(
  'projection_state',
  {
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    projection: projectionKind('projection').notNull(),
    publishedRevision: integer('published_revision'),
    publishedGeneration: integer('published_generation'),
    inputsHash: text('inputs_hash'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    desiredGeneration: integer('desired_generation').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'projection_state_pk', columns: [t.workspaceId, t.itemId, t.projection] }),
    foreignKey({
      name: 'projection_state_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    index('projection_state_stale_idx')
      .on(t.workspaceId, t.projection)
      .where(sql`${t.publishedGeneration} is null or ${t.publishedGeneration} < ${t.desiredGeneration}`),
    check(
      'projection_state_published_check',
      sql`num_nonnulls(${t.publishedRevision}, ${t.publishedGeneration}, ${t.inputsHash}, ${t.publishedAt}) in (0, 4)`,
    ),
    check('projection_state_revision_check', sql`${t.publishedRevision} >= 1`),
    check('projection_state_generation_check', sql`${t.desiredGeneration} >= 1 and ${t.publishedGeneration} between 1 and ${t.desiredGeneration}`),
    check('projection_state_inputs_hash_check', hex64(t.inputsHash)),
  ],
);
