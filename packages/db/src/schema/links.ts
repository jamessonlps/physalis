import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, real, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, hex32, primaryId, workspaceId } from './columns.ts';
import { linkCategory, linkKind } from './enums.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';

export const links = pgTable(
  'links',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    fromItemId: uuid('from_item_id').notNull(),
    toItemId: uuid('to_item_id').notNull(),
    kind: linkKind('kind').notNull(),
    category: linkCategory('category').notNull(),
    authorActorId: uuid('author_actor_id'),
    confidence: real('confidence'),
    model: text('model'),
    transformVersion: text('transform_version'),
    traceId: text('trace_id'),
    sourceRevision: integer('source_revision'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'links_from_fk',
      columns: [t.workspaceId, t.fromItemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'links_to_fk',
      columns: [t.workspaceId, t.toItemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'links_author_fk',
      columns: [t.workspaceId, t.authorActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('links_workspace_id_unique').on(t.workspaceId, t.id),
    unique('links_pair_unique').on(t.workspaceId, t.fromItemId, t.toItemId, t.kind, t.category),
    uniqueIndex('links_manual_pair_unique_idx')
      .on(t.workspaceId, t.kind, sql`least(${t.fromItemId}, ${t.toItemId})`, sql`greatest(${t.fromItemId}, ${t.toItemId})`)
      .where(sql`${t.category} = 'manual'`),
    index('links_from_idx').on(t.workspaceId, t.fromItemId),
    index('links_to_idx').on(t.workspaceId, t.toItemId),
    check('links_distinct_check', sql`${t.fromItemId} <> ${t.toItemId}`),
    check('links_confidence_check', sql`${t.confidence} between 0 and 1`),
    check('links_trace_check', hex32(t.traceId)),
    check('links_source_revision_check', sql`${t.sourceRevision} >= 1`),
    check('links_mentions_check', sql`${t.kind} <> 'mentions' or ${t.category} <> 'manual'`),
    check(
      'links_provenance_check',
      sql`(${t.category} = 'manual' and ${t.authorActorId} is not null and ${t.confidence} is null and ${t.model} is null)
        or (${t.category} = 'extracted' and ${t.transformVersion} is not null and ${t.traceId} is not null and ${t.sourceRevision} is not null)
        or (${t.category} = 'inferred' and ${t.model} is not null and ${t.confidence} is not null and ${t.transformVersion} is not null and ${t.traceId} is not null)`,
    ),
  ],
);
