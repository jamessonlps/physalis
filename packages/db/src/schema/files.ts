import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, hex64, primaryId, timestampTz, workspaceId } from './columns.ts';
import { fileState, itemType } from './enums.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';
import { ATTACHMENT_MAX_BYTES } from './limits.ts';

export const files = pgTable(
  'files',
  {
    itemId: uuid('item_id').primaryKey(),
    workspaceId: workspaceId(),
    itemType: itemType('item_type').notNull().default('file'),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    sha256: text('sha256'),
    state: fileState('state').notNull().default('pending'),
    availableAt: timestampTz('available_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'files_item_fk',
      columns: [t.workspaceId, t.itemId, t.itemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    unique('files_workspace_item_unique').on(t.workspaceId, t.itemId),
    unique('files_storage_key_unique').on(t.storageKey),
    index('files_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.state} = 'pending'`),
    check('files_item_type_check', sql`${t.itemType} = 'file'`),
    check('files_storage_key_check', sql`char_length(${t.storageKey}) between 1 and 512`),
    check(
      'files_mime_type_check',
      sql`char_length(${t.mimeType}) <= 255 and ${t.mimeType} ~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$'`,
    ),
    check('files_size_check', sql`${t.sizeBytes} between 1 and ${sql.raw(String(ATTACHMENT_MAX_BYTES))}`),
    check('files_sha256_check', hex64(t.sha256)),
    check(
      'files_available_check',
      sql`${t.state} <> 'available' or (${t.sizeBytes} is not null and ${t.sha256} is not null and ${t.availableAt} is not null)`,
    ),
  ],
);

export const attachments = pgTable(
  'attachments',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    ownerItemId: uuid('owner_item_id').notNull(),
    ownerItemType: itemType('owner_item_type').notNull(),
    fileItemId: uuid('file_item_id').notNull(),
    authorActorId: uuid('author_actor_id').notNull(),
    createdAt: createdAt(),
    deletedAt: timestampTz('deleted_at'),
  },
  (t) => [
    foreignKey({
      name: 'attachments_owner_fk',
      columns: [t.workspaceId, t.ownerItemId, t.ownerItemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    foreignKey({
      name: 'attachments_file_fk',
      columns: [t.workspaceId, t.fileItemId],
      foreignColumns: [files.workspaceId, files.itemId],
    }),
    foreignKey({
      name: 'attachments_author_fk',
      columns: [t.workspaceId, t.authorActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('attachments_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('attachments_owner_file_unique_idx')
      .on(t.workspaceId, t.ownerItemId, t.fileItemId)
      .where(sql`${t.deletedAt} is null`),
    index('attachments_owner_idx').on(t.workspaceId, t.ownerItemId, t.createdAt),
    check('attachments_owner_type_check', sql`${t.ownerItemType} in ('task', 'doc', 'chat')`),
  ],
);
