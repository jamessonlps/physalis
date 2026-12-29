import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, workspaceId } from './columns.ts';
import { docOperations, docs } from './docs.ts';
import { actors } from './identity.ts';
import { DOC_MAX_BYTES } from './limits.ts';

export const docVersions = pgTable(
  'doc_versions',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    docItemId: uuid('doc_item_id').notNull(),
    seq: integer('seq').notNull(),
    via: text('via').notNull(),
    operationId: uuid('operation_id'),
    restoredFromVersionId: uuid('restored_from_version_id'),
    projectionMd: text('projection_md').notNull(),
    blocksJson: jsonb('blocks_json').notNull(),
    blockDigest: jsonb('block_digest').notNull(),
    contentHash: text('content_hash').notNull(),
    summary: jsonb('summary').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    serializerVersion: integer('serializer_version').notNull(),
    itemRevision: integer('item_revision').notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'doc_versions_doc_fk',
      columns: [t.workspaceId, t.docItemId],
      foreignColumns: [docs.workspaceId, docs.itemId],
    }),
    foreignKey({
      name: 'doc_versions_operation_fk',
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [docOperations.workspaceId, docOperations.id],
    }),
    foreignKey({
      name: 'doc_versions_restored_from_fk',
      columns: [t.workspaceId, t.restoredFromVersionId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    unique('doc_versions_workspace_id_unique').on(t.workspaceId, t.id),
    unique('doc_versions_doc_seq_unique').on(t.workspaceId, t.docItemId, t.seq),
    index('doc_versions_doc_seq_idx').on(t.workspaceId, t.docItemId, t.seq.desc()),
    uniqueIndex('doc_versions_operation_unique')
      .on(t.workspaceId, t.operationId)
      .where(sql`${t.operationId} is not null`),
    index('doc_versions_editor_created_idx')
      .on(t.workspaceId, t.createdAt)
      .where(sql`${t.via} = 'editor'`),
    check('doc_versions_via_check', sql`${t.via} in ('baseline', 'editor', 'mcp', 'brain', 'restore', 'undo')`),
    check('doc_versions_seq_check', sql`${t.seq} >= 1`),
    check(
      'doc_versions_operation_check',
      sql`(${t.via} in ('mcp', 'brain', 'restore', 'undo')) = (${t.operationId} is not null)`,
    ),
    check('doc_versions_restored_from_check', sql`(${t.via} = 'restore') = (${t.restoredFromVersionId} is not null)`),
    check('doc_versions_projection_size_check', sql`octet_length(${t.projectionMd}) <= ${sql.raw(String(DOC_MAX_BYTES))}`),
    check(
      'doc_versions_json_check',
      sql`jsonb_typeof(${t.blocksJson}) = 'array' and jsonb_typeof(${t.blockDigest}) = 'array' and jsonb_typeof(${t.summary}) = 'object'`,
    ),
    check('doc_versions_content_hash_check', sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`),
    check('doc_versions_schema_version_check', sql`${t.schemaVersion} >= 1`),
    check('doc_versions_serializer_version_check', sql`${t.serializerVersion} >= 1`),
    check('doc_versions_item_revision_check', sql`${t.itemRevision} >= 1`),
    check('doc_versions_updated_at_check', sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);

export const docVersionAuthors = pgTable(
  'doc_version_authors',
  {
    workspaceId: workspaceId(),
    versionId: uuid('version_id').notNull(),
    actorId: uuid('actor_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'doc_version_authors_pk', columns: [t.versionId, t.actorId] }),
    foreignKey({
      name: 'doc_version_authors_version_fk',
      columns: [t.workspaceId, t.versionId],
      foreignColumns: [docVersions.workspaceId, docVersions.id],
    }),
    foreignKey({
      name: 'doc_version_authors_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
  ],
);
