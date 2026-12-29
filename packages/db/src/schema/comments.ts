import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { agentSessions } from './agents.ts';
import { createdAt, DESCRIPTION_MAX_LENGTH, primaryId, timestampTz, workspaceId } from './columns.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';

export const comments = pgTable(
  'comments',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    authorActorId: uuid('author_actor_id').notNull(),
    sessionId: uuid('session_id'),
    bodyMd: text('body_md').notNull(),
    createdAt: createdAt(),
    editedAt: timestampTz('edited_at'),
    deletedAt: timestampTz('deleted_at'),
  },
  (t) => [
    foreignKey({
      name: 'comments_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'comments_author_fk',
      columns: [t.workspaceId, t.authorActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'comments_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [agentSessions.workspaceId, agentSessions.id],
    }),
    unique('comments_workspace_id_unique').on(t.workspaceId, t.id),
    index('comments_item_idx').on(t.workspaceId, t.itemId, t.createdAt, t.id),
    index('comments_session_idx')
      .on(t.workspaceId, t.sessionId)
      .where(sql`${t.sessionId} is not null`),
    check(
      'comments_body_check',
      sql`char_length(${t.bodyMd}) between 1 and ${sql.raw(String(DESCRIPTION_MAX_LENGTH))} and ${t.bodyMd} ~ '\\S'`,
    ),
    check('comments_edited_check', sql`${t.editedAt} >= ${t.createdAt}`),
    check('comments_deleted_check', sql`${t.deletedAt} >= ${t.createdAt}`),
  ],
);
