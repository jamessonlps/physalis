import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { agentSessions } from './agents.ts';
import { bytea, code, createdAt, hex32, primaryId, trimmedText, timestampTz, tsvector, workspaceId } from './columns.ts';
import { docOperationKind, itemType } from './enums.ts';
import { folders, lists, spaces } from './hierarchy.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';
import { DOC_EDIT_PAYLOAD_MAX_BYTES, DOC_MAX_BYTES } from './limits.ts';

export const docs = pgTable(
  'docs',
  {
    itemId: uuid('item_id').primaryKey(),
    workspaceId: workspaceId(),
    itemType: itemType('item_type').notNull().default('doc'),
    spaceId: uuid('space_id'),
    folderId: uuid('folder_id'),
    listId: uuid('list_id'),
    ydoc: bytea('ydoc'),
    projectionMd: text('projection_md').notNull().default(''),
    blocksJson: jsonb('blocks_json'),
    projectionRevision: integer('projection_revision').notNull().default(1),
    serializerVersion: integer('serializer_version').notNull().default(1),
    schemaVersion: integer('schema_version').notNull().default(1),
    tsv: tsvector('tsv').notNull().default(sql`''::tsvector`),
    position: text('position').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'docs_item_fk',
      columns: [t.workspaceId, t.itemId, t.itemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    foreignKey({
      name: 'docs_space_fk',
      columns: [t.workspaceId, t.spaceId],
      foreignColumns: [spaces.workspaceId, spaces.id],
    }),
    foreignKey({
      name: 'docs_folder_fk',
      columns: [t.workspaceId, t.folderId],
      foreignColumns: [folders.workspaceId, folders.id],
    }),
    foreignKey({
      name: 'docs_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    unique('docs_workspace_item_unique').on(t.workspaceId, t.itemId),
    index('docs_space_idx')
      .on(t.workspaceId, t.spaceId)
      .where(sql`${t.spaceId} is not null`),
    index('docs_folder_idx')
      .on(t.workspaceId, t.folderId)
      .where(sql`${t.folderId} is not null`),
    index('docs_list_idx')
      .on(t.workspaceId, t.listId)
      .where(sql`${t.listId} is not null`),
    index('docs_tsv_gin_idx').using('gin', t.tsv),
    check('docs_item_type_check', sql`${t.itemType} = 'doc'`),
    check('docs_location_check', sql`num_nonnulls(${t.spaceId}, ${t.folderId}, ${t.listId}) = 1`),
    check('docs_projection_size_check', sql`octet_length(${t.projectionMd}) <= ${sql.raw(String(DOC_MAX_BYTES))}`),
    check('docs_projection_revision_check', sql`${t.projectionRevision} >= 1`),
    check('docs_serializer_version_check', sql`${t.serializerVersion} >= 1`),
    check('docs_schema_version_check', sql`${t.schemaVersion} >= 1`),
  ],
);

export const docOperations = pgTable(
  'doc_operations',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    docItemId: uuid('doc_item_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    sessionId: uuid('session_id'),
    kind: docOperationKind('kind').notNull(),
    key: text('key').notNull(),
    contentMd: text('content_md').notNull().default(''),
    payload: jsonb('payload'),
    traceId: text('trace_id'),
    createdAt: createdAt(),
    appliedAt: timestampTz('applied_at'),
    errorCode: text('error_code'),
  },
  (t) => [
    foreignKey({
      name: 'doc_operations_doc_fk',
      columns: [t.workspaceId, t.docItemId],
      foreignColumns: [docs.workspaceId, docs.itemId],
    }),
    foreignKey({
      name: 'doc_operations_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'doc_operations_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [agentSessions.workspaceId, agentSessions.id],
    }),
    unique('doc_operations_workspace_id_unique').on(t.workspaceId, t.id),
    unique('doc_operations_doc_actor_key_unique').on(t.workspaceId, t.docItemId, t.actorId, t.key),
    index('doc_operations_doc_idx').on(t.workspaceId, t.docItemId, t.createdAt),
    index('doc_operations_queue_idx')
      .on(t.workspaceId, t.docItemId, t.createdAt)
      .where(sql`${t.appliedAt} is null and ${t.errorCode} is null`),
    check('doc_operations_key_check', trimmedText(t.key, 200)),
    check(
      'doc_operations_content_check',
      sql`(${t.kind} = 'append' and octet_length(${t.contentMd}) between 1 and ${sql.raw(String(DOC_MAX_BYTES))} and ${t.payload} is null) or (${t.kind} <> 'append' and ${t.contentMd} = '' and ${t.payload} is not null and jsonb_typeof(${t.payload}) = 'object' and octet_length(${t.payload}::text) <= ${sql.raw(String(DOC_EDIT_PAYLOAD_MAX_BYTES))})`,
    ),
    check('doc_operations_trace_check', hex32(t.traceId)),
    check('doc_operations_error_code_check', code(t.errorCode)),
    check('doc_operations_result_check', sql`num_nonnulls(${t.appliedAt}, ${t.errorCode}) <= 1`),
  ],
);
