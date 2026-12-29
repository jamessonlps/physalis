import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, primaryId, timestampTz, workspaceId } from './columns.ts';
import { itemType } from './enums.ts';
import { actors, workspaces } from './identity.ts';
import { items } from './items.ts';

export const githubCredentials = pgTable(
  'github_credentials',
  {
    workspaceId: workspaceId().primaryKey(),
    ciphertext: bytea('ciphertext').notNull(),
    nonce: bytea('nonce').notNull(),
    tag: bytea('tag').notNull(),
    keyFingerprint: text('key_fingerprint').notNull(),
    scheme: smallint('scheme').notNull(),
    state: text('state').notNull().default('pending'),
    login: text('login'),
    checkedAt: timestampTz('checked_at'),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
    setByActorId: uuid('set_by_actor_id').notNull(),
  },
  (t) => [
    foreignKey({ name: 'github_credentials_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({ name: 'github_credentials_set_by_fk', columns: [t.workspaceId, t.setByActorId], foreignColumns: [actors.workspaceId, actors.id] }),
    check('github_credentials_ciphertext_check', sql`octet_length(${t.ciphertext}) between 1 and 4096`),
    check('github_credentials_nonce_check', sql`octet_length(${t.nonce}) = 12`),
    check('github_credentials_tag_check', sql`octet_length(${t.tag}) = 16`),
    check('github_credentials_fingerprint_check', sql`${t.keyFingerprint} ~ '^[0-9a-f]{32}$'`),
    check('github_credentials_scheme_check', sql`${t.scheme} = 1`),
    check('github_credentials_state_check', sql`${t.state} in ('pending', 'ok', 'rejected')`),
    check('github_credentials_login_check', sql`${t.login} is null or ${t.login} ~ '^[A-Za-z0-9-]{1,39}$'`),
    check('github_credentials_ok_login_check', sql`${t.state} <> 'ok' or ${t.login} is not null`),
  ],
);

export const taskPullRequests = pgTable(
  'task_pull_requests',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    itemId: uuid('item_id').notNull(),
    itemType: itemType('item_type').notNull().default('task'),
    owner: text('owner').notNull(),
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    title: text('title'),
    state: text('state'),
    authorLogin: text('author_login'),
    mergedAt: timestampTz('merged_at'),
    prUpdatedAt: timestampTz('pr_updated_at'),
    etag: text('etag'),
    syncState: text('sync_state').notNull().default('pending'),
    checkedAt: timestampTz('checked_at'),
    linkedByActorId: uuid('linked_by_actor_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: 'task_pull_requests_item_fk', columns: [t.workspaceId, t.itemId, t.itemType], foreignColumns: [items.workspaceId, items.id, items.type] }),
    foreignKey({ name: 'task_pull_requests_linked_by_fk', columns: [t.workspaceId, t.linkedByActorId], foreignColumns: [actors.workspaceId, actors.id] }),
    unique('task_pull_requests_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('task_pull_requests_pair_unique_idx').on(t.workspaceId, t.itemId, sql`lower(${t.owner})`, sql`lower(${t.repo})`, t.number),
    index('task_pull_requests_item_idx').on(t.workspaceId, t.itemId),
    index('task_pull_requests_due_idx').on(t.workspaceId, t.checkedAt).where(sql`${t.state} is distinct from 'merged'`),
    check('task_pull_requests_item_type_check', sql`${t.itemType} = 'task'`),
    check('task_pull_requests_owner_check', sql`${t.owner} ~ '^[A-Za-z0-9-]{1,39}$'`),
    check('task_pull_requests_repo_check', sql`${t.repo} ~ '^[A-Za-z0-9._-]{1,100}$'`),
    check('task_pull_requests_number_check', sql`${t.number} >= 1`),
    check('task_pull_requests_title_check', sql`${t.title} is null or char_length(${t.title}) between 1 and 1000`),
    check('task_pull_requests_state_check', sql`${t.state} is null or ${t.state} in ('draft', 'open', 'merged', 'closed')`),
    check('task_pull_requests_author_check', sql`${t.authorLogin} is null or ${t.authorLogin} ~ '^[A-Za-z0-9-]{1,39}(\\[bot\\])?$'`),
    check('task_pull_requests_etag_check', sql`${t.etag} is null or char_length(${t.etag}) between 1 and 200`),
    check('task_pull_requests_sync_state_check', sql`${t.syncState} in ('pending', 'ok', 'no_token', 'token_rejected', 'no_access', 'error')`),
    check('task_pull_requests_pending_check', sql`(${t.syncState} = 'pending') = (${t.checkedAt} is null)`),
    check('task_pull_requests_snapshot_check', sql`(${t.state} is null) = (${t.title} is null)`),
  ],
);
