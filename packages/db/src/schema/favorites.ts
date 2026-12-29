import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, workspaceId } from './columns.ts';
import { lists } from './hierarchy.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';

export const favorites = pgTable(
  'favorites',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    actorId: uuid('actor_id').notNull(),
    listId: uuid('list_id'),
    itemId: uuid('item_id'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'favorites_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'favorites_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    foreignKey({
      name: 'favorites_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    unique('favorites_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('favorites_list_unique_idx')
      .on(t.workspaceId, t.actorId, t.listId)
      .where(sql`${t.listId} is not null`),
    uniqueIndex('favorites_item_unique_idx')
      .on(t.workspaceId, t.actorId, t.itemId)
      .where(sql`${t.itemId} is not null`),
    index('favorites_actor_idx').on(t.workspaceId, t.actorId, t.createdAt),
    check('favorites_target_check', sql`num_nonnulls(${t.listId}, ${t.itemId}) = 1`),
  ],
);
