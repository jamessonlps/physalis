import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pos, primaryId, trimmedText, workspaceId } from './columns.ts';
import { itemType } from './enums.ts';
import { items } from './items.ts';
import { CHECKLIST_ITEM_MAX, CHECKLIST_TITLE_MAX } from './limits.ts';

export const checklists = pgTable(
  'checklists',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    itemType: itemType('item_type').notNull().default('task'),
    title: text('title').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'checklists_item_fk',
      columns: [t.workspaceId, t.itemId, t.itemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    unique('checklists_workspace_id_unique').on(t.workspaceId, t.id),
    index('checklists_item_idx').on(t.workspaceId, t.itemId),
    check('checklists_item_type_check', sql`${t.itemType} = 'task'`),
    check('checklists_title_check', trimmedText(t.title, CHECKLIST_TITLE_MAX)),
  ],
);

export const checklistItems = pgTable(
  'checklist_items',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    checklistId: uuid('checklist_id').notNull(),
    text: text('text').notNull(),
    done: boolean('done').notNull().default(false),
    position: text('position').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'checklist_items_checklist_fk',
      columns: [t.workspaceId, t.checklistId],
      foreignColumns: [checklists.workspaceId, checklists.id],
    }).onDelete('cascade'),
    unique('checklist_items_workspace_id_unique').on(t.workspaceId, t.id),
    index('checklist_items_position_idx').on(t.workspaceId, t.checklistId, t.position),
    check('checklist_items_text_check', trimmedText(t.text, CHECKLIST_ITEM_MAX)),
    check('checklist_items_position_check', pos(t.position)),
  ],
);
