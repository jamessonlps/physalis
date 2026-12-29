import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestampTz, trimmedText, workspaceId } from './columns.ts';
import { viewKind } from './enums.ts';
import { lists } from './hierarchy.ts';
import { VIEW_NAME_MAX } from './limits.ts';

export const views = pgTable(
  'views',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    listId: uuid('list_id').notNull(),
    kind: viewKind('kind').notNull(),
    name: text('name').notNull(),
    builtIn: boolean('built_in').notNull().default(false),
    options: jsonb('options').notNull(),
    revision: integer('revision').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'views_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    unique('views_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('views_built_in_unique_idx')
      .on(t.workspaceId, t.listId, t.kind)
      .where(sql`${t.builtIn}`),
    index('views_list_idx').on(t.workspaceId, t.listId),
    check('views_name_check', trimmedText(t.name, VIEW_NAME_MAX)),
    check('views_options_check', sql`jsonb_typeof(${t.options}) = 'object'`),
    check('views_revision_check', sql`${t.revision} >= 1`),
  ],
);
