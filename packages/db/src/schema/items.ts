import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAt,
  DESCRIPTION_MAX_LENGTH,
  primaryId,
  TITLE_MAX_LENGTH,
  trimmedText,
  tsvector,
  workspaceId,
} from './columns.ts';
import { itemType, taskPriority, taskType } from './enums.ts';
import { lists, statuses } from './hierarchy.ts';
import { actors, workspaces } from './identity.ts';

export const items = pgTable(
  'items',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    type: itemType('type').notNull(),
    title: text('title').notNull(),
    ref: text('ref').notNull(),
    revision: integer('revision').notNull().default(1),
    authorActorId: uuid('author_actor_id').notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedByActorId: uuid('deleted_by_actor_id'),
    source: text('source'),
    sourceAccount: text('source_account'),
    sourceExternalId: text('source_external_id'),
  },
  (t) => [
    foreignKey({ name: 'items_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'items_author_fk',
      columns: [t.workspaceId, t.authorActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'items_deleted_by_fk',
      columns: [t.workspaceId, t.deletedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('items_workspace_id_unique').on(t.workspaceId, t.id),
    unique('items_workspace_id_type_unique').on(t.workspaceId, t.id, t.type),
    unique('items_workspace_ref_unique').on(t.workspaceId, t.ref),
    uniqueIndex('items_source_unique_idx')
      .on(t.workspaceId, t.source, sql`coalesce(${t.sourceAccount}, '')`, t.sourceExternalId)
      .where(sql`${t.sourceExternalId} is not null`),
    index('items_trash_idx')
      .on(t.workspaceId, t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    check('items_deleted_by_check', sql`${t.deletedByActorId} is null or ${t.deletedAt} is not null`),
    check('items_title_check', trimmedText(t.title, TITLE_MAX_LENGTH)),
    check('items_ref_check', sql`${t.ref} ~ '^[A-Z][A-Z0-9]*-[1-9][0-9]*$'`),
    check('items_revision_check', sql`${t.revision} >= 1`),
    check(
      'items_source_check',
      sql`(${t.source} is null) = (${t.sourceExternalId} is null) and (${t.sourceAccount} is null or ${t.source} is not null)`,
    ),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    itemId: uuid('item_id').primaryKey(),
    workspaceId: workspaceId(),
    itemType: itemType('item_type').notNull().default('task'),
    listId: uuid('list_id').notNull(),
    parentTaskId: uuid('parent_task_id'),
    descriptionMd: text('description_md').notNull().default(''),
    statusId: uuid('status_id').notNull(),
    taskType: taskType('task_type').notNull().default('task'),
    priority: taskPriority('priority'),
    startDate: date('start_date', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    assigneeActorId: uuid('assignee_actor_id'),
    estimateMinutes: integer('estimate_minutes'),
    recurrence: jsonb('recurrence'),
    recurrenceSpawnedTaskId: uuid('recurrence_spawned_task_id'),
    position: text('position').notNull(),
    tsv: tsvector('tsv').notNull().default(sql`''::tsvector`),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'tasks_item_fk',
      columns: [t.workspaceId, t.itemId, t.itemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    foreignKey({
      name: 'tasks_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    foreignKey({
      name: 'tasks_status_fk',
      columns: [t.workspaceId, t.listId, t.statusId],
      foreignColumns: [statuses.workspaceId, statuses.listId, statuses.id],
    }),
    foreignKey({
      name: 'tasks_assignee_fk',
      columns: [t.workspaceId, t.assigneeActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'tasks_parent_fk',
      columns: [t.workspaceId, t.listId, t.parentTaskId],
      foreignColumns: [t.workspaceId, t.listId, t.itemId],
    }),
    foreignKey({
      name: 'tasks_recurrence_spawned_task_fk',
      columns: [t.workspaceId, t.recurrenceSpawnedTaskId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    unique('tasks_workspace_list_item_unique').on(t.workspaceId, t.listId, t.itemId),
    index('tasks_list_status_idx').on(t.workspaceId, t.listId, t.statusId),
    index('tasks_parent_idx').on(t.workspaceId, t.parentTaskId),
    index('tasks_due_date_idx')
      .on(t.workspaceId, t.dueDate)
      .where(sql`${t.dueDate} is not null`),
    uniqueIndex('tasks_recurrence_spawned_unique_idx')
      .on(t.workspaceId, t.recurrenceSpawnedTaskId)
      .where(sql`${t.recurrenceSpawnedTaskId} is not null`),
    index('tasks_tsv_gin_idx').using('gin', t.tsv),
    check('tasks_item_type_check', sql`${t.itemType} = 'task'`),
    check('tasks_parent_not_self_check', sql`${t.parentTaskId} <> ${t.itemId}`),
    check('tasks_description_check', sql`char_length(${t.descriptionMd}) <= ${sql.raw(String(DESCRIPTION_MAX_LENGTH))}`),
    check('tasks_recurrence_check', sql`jsonb_typeof(${t.recurrence}) = 'object'`),
    check('tasks_recurrence_spawned_check', sql`${t.recurrenceSpawnedTaskId} <> ${t.itemId}`),
    check('tasks_estimate_check', sql`${t.estimateMinutes} >= 0`),
    check('tasks_position_check', sql`char_length(${t.position}) > 0`),
  ],
);
