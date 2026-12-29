import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, primaryKey, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, trimmedText, workspaceId } from './columns.ts';
import { categoryColor } from './enums.ts';
import { workspaces } from './identity.ts';
import { items } from './items.ts';
import { TAG_NAME_MAX } from './limits.ts';

export const tags = pgTable(
  'tags',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    color: categoryColor('color').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: 'tags_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    unique('tags_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('tags_name_unique_idx').on(t.workspaceId, sql`lower(${t.name})`),
    check('tags_name_check', trimmedText(t.name, TAG_NAME_MAX)),
  ],
);

export const itemTags = pgTable(
  'item_tags',
  {
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    position: integer('position').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'item_tags_pkey', columns: [t.workspaceId, t.itemId, t.tagId] }),
    foreignKey({
      name: 'item_tags_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'item_tags_tag_fk',
      columns: [t.workspaceId, t.tagId],
      foreignColumns: [tags.workspaceId, tags.id],
    }).onDelete('cascade'),
    index('item_tags_tag_idx').on(t.workspaceId, t.tagId),
    check('item_tags_position_check', sql`${t.position} >= 0`),
  ],
);
