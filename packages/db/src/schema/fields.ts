import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, numeric, pgTable, primaryKey, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pos, primaryId, timestampTz, trimmedText, workspaceId } from './columns.ts';
import { categoryColor, fieldType } from './enums.ts';
import { lists } from './hierarchy.ts';
import { workspaces } from './identity.ts';
import { items } from './items.ts';
import { FIELD_NAME_MAX, FIELD_OPTION_LABEL_MAX, FIELD_TEXT_MAX } from './limits.ts';

export const fieldDefs = pgTable(
  'field_defs',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    type: fieldType('type').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: 'field_defs_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    unique('field_defs_workspace_id_unique').on(t.workspaceId, t.id),
    unique('field_defs_workspace_id_type_unique').on(t.workspaceId, t.id, t.type),
    uniqueIndex('field_defs_name_unique_idx').on(t.workspaceId, sql`lower(${t.name})`),
    check('field_defs_name_check', trimmedText(t.name, FIELD_NAME_MAX)),
  ],
);

export const fieldOptions = pgTable(
  'field_options',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    fieldId: uuid('field_id').notNull(),
    fieldType: fieldType('field_type').notNull().default('dropdown'),
    label: text('label').notNull(),
    color: categoryColor('color').notNull(),
    position: text('position').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'field_options_field_fk',
      columns: [t.workspaceId, t.fieldId, t.fieldType],
      foreignColumns: [fieldDefs.workspaceId, fieldDefs.id, fieldDefs.type],
    }).onDelete('cascade'),
    unique('field_options_workspace_id_unique').on(t.workspaceId, t.id),
    unique('field_options_workspace_field_id_unique').on(t.workspaceId, t.fieldId, t.id),
    check('field_options_field_type_check', sql`${t.fieldType} = 'dropdown'`),
    check('field_options_label_check', trimmedText(t.label, FIELD_OPTION_LABEL_MAX)),
    check('field_options_position_check', pos(t.position)),
  ],
);

export const fieldLists = pgTable(
  'field_lists',
  {
    workspaceId: workspaceId(),
    fieldId: uuid('field_id').notNull(),
    listId: uuid('list_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'field_lists_pkey', columns: [t.workspaceId, t.fieldId, t.listId] }),
    foreignKey({
      name: 'field_lists_field_fk',
      columns: [t.workspaceId, t.fieldId],
      foreignColumns: [fieldDefs.workspaceId, fieldDefs.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'field_lists_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    index('field_lists_list_idx').on(t.workspaceId, t.listId),
  ],
);

export const fieldValues = pgTable(
  'field_values',
  {
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    fieldId: uuid('field_id').notNull(),
    fieldType: fieldType('field_type').notNull(),
    valueText: text('value_text'),
    valueNumber: numeric('value_number'),
    valueDate: date('value_date', { mode: 'string' }),
    optionId: uuid('option_id'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'field_values_pkey', columns: [t.workspaceId, t.itemId, t.fieldId] }),
    foreignKey({
      name: 'field_values_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'field_values_field_fk',
      columns: [t.workspaceId, t.fieldId, t.fieldType],
      foreignColumns: [fieldDefs.workspaceId, fieldDefs.id, fieldDefs.type],
    }).onDelete('cascade'),
    foreignKey({
      name: 'field_values_option_fk',
      columns: [t.workspaceId, t.fieldId, t.optionId],
      foreignColumns: [fieldOptions.workspaceId, fieldOptions.fieldId, fieldOptions.id],
    }).onDelete('cascade'),
    index('field_values_number_idx')
      .on(t.workspaceId, t.fieldId, t.valueNumber)
      .where(sql`${t.valueNumber} is not null`),
    index('field_values_date_idx')
      .on(t.workspaceId, t.fieldId, t.valueDate)
      .where(sql`${t.valueDate} is not null`),
    index('field_values_option_idx')
      .on(t.workspaceId, t.fieldId, t.optionId)
      .where(sql`${t.optionId} is not null`),
    check(
      'field_values_value_check',
      sql`num_nonnulls(${t.valueText}, ${t.valueNumber}, ${t.valueDate}, ${t.optionId}) = 1 and (
        (${t.fieldType} = 'text' and ${t.valueText} is not null)
        or (${t.fieldType} = 'number' and ${t.valueNumber} is not null)
        or (${t.fieldType} = 'date' and ${t.valueDate} is not null)
        or (${t.fieldType} = 'dropdown' and ${t.optionId} is not null))`,
    ),
    check('field_values_text_check', trimmedText(t.valueText, FIELD_TEXT_MAX)),
    check('field_values_number_check', sql`${t.valueNumber} between -1e15 and 1e15`),
  ],
);
