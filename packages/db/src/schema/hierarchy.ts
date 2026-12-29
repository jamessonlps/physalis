import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { FOLDER_MAX_DEPTH } from '@physalis/contracts';
import { createdAt, primaryId, trimmedText, workspaceId } from './columns.ts';
import { aiPolicy, CATEGORY_COLORS, statusGroup } from './enums.ts';
import { workspaces } from './identity.ts';

export const spaces = pgTable(
  'spaces',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    position: text('position').notNull(),
    aiPolicy: aiPolicy('ai_policy').notNull().default('allowed'),
    createdAt: createdAt(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'spaces_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    unique('spaces_workspace_id_unique').on(t.workspaceId, t.id),
    check('spaces_name_check', trimmedText(t.name, 200)),
    check('spaces_archived_check', sql`${t.archivedAt} >= ${t.createdAt}`),
  ],
);

export const folders = pgTable(
  'folders',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    spaceId: uuid('space_id').notNull(),
    parentFolderId: uuid('parent_folder_id'),
    pathIds: uuid('path_ids').array().notNull(),
    parentPathIds: uuid('parent_path_ids')
      .array()
      .generatedAlwaysAs(sql`case when cardinality(path_ids) > 1 then trim_array(path_ids, 1) end`),
    name: text('name').notNull(),
    position: text('position').notNull(),
    createdAt: createdAt(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'folders_space_fk',
      columns: [t.workspaceId, t.spaceId],
      foreignColumns: [spaces.workspaceId, spaces.id],
    }),
    unique('folders_workspace_id_unique').on(t.workspaceId, t.id),
    unique('folders_workspace_space_id_unique').on(t.workspaceId, t.spaceId, t.id),
    unique('folders_path_unique').on(t.workspaceId, t.spaceId, t.pathIds),
    foreignKey({
      name: 'folders_parent_fk',
      columns: [t.workspaceId, t.spaceId, t.parentPathIds],
      foreignColumns: [t.workspaceId, t.spaceId, t.pathIds],
    }),
    index('folders_path_gin_idx').using('gin', t.pathIds),
    check('folders_name_check', trimmedText(t.name, 200)),
    check('folders_archived_check', sql`${t.archivedAt} >= ${t.createdAt}`),
    check(
      'folders_path_shape_check',
      sql`array_ndims(${t.pathIds}) = 1 and array_lower(${t.pathIds}, 1) = 1 and array_position(${t.pathIds}, null) is null`,
    ),
    check('folders_depth_check', sql`cardinality(${t.pathIds}) between 1 and ${sql.raw(String(FOLDER_MAX_DEPTH))}`),
    check('folders_path_last_check', sql`${t.pathIds}[cardinality(${t.pathIds})] = ${t.id}`),
    check('folders_parent_null_check', sql`(${t.parentFolderId} is null) = (cardinality(${t.pathIds}) = 1)`),
    check(
      'folders_parent_penultimate_check',
      sql`${t.parentFolderId} is null or ${t.pathIds}[cardinality(${t.pathIds}) - 1] = ${t.parentFolderId}`,
    ),
  ],
);

export const lists = pgTable(
  'lists',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    spaceId: uuid('space_id').notNull(),
    folderId: uuid('folder_id'),
    name: text('name').notNull(),
    position: text('position').notNull(),
    createdAt: createdAt(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'lists_space_fk',
      columns: [t.workspaceId, t.spaceId],
      foreignColumns: [spaces.workspaceId, spaces.id],
    }),
    foreignKey({
      name: 'lists_folder_fk',
      columns: [t.workspaceId, t.spaceId, t.folderId],
      foreignColumns: [folders.workspaceId, folders.spaceId, folders.id],
    }),
    unique('lists_workspace_id_unique').on(t.workspaceId, t.id),
    check('lists_name_check', trimmedText(t.name, 200)),
    check('lists_archived_check', sql`${t.archivedAt} >= ${t.createdAt}`),
  ],
);

export const statuses = pgTable(
  'statuses',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    listId: uuid('list_id').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    group: statusGroup('group').notNull(),
    position: text('position').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'statuses_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    unique('statuses_workspace_id_unique').on(t.workspaceId, t.id),
    unique('statuses_workspace_list_id_unique').on(t.workspaceId, t.listId, t.id),
    uniqueIndex('statuses_one_default_per_group_idx')
      .on(t.listId, t.group)
      .where(sql`${t.isDefault}`),
    uniqueIndex('statuses_name_unique_idx').on(t.listId, sql`lower(${t.name})`),
    check('statuses_name_check', trimmedText(t.name, 100)),
    check('statuses_color_check', sql`${t.color} in (${sql.raw(CATEGORY_COLORS.map((color) => `'${color}'`).join(', '))})`),
  ],
);
