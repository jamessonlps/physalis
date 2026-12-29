import { CONNECTION_KINDS, CONNECTION_SCOPES } from '@physalis/contracts';
import { sql, type SQL } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, hex64, primaryId, trimmedText, workspaceId } from './columns.ts';
import { folders, lists, spaces } from './hierarchy.ts';
import { actors, users, workspaces } from './identity.ts';
import { files } from './files.ts';
import { items } from './items.ts';
import { oauthClients } from './oauth.ts';

function textIn(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(', '))})`;
}

function textArrayWithin(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} <@ array[${sql.raw(values.map((value) => `'${value}'`).join(', '))}]::text[]`;
}

function atMostOnePlace(space: AnyPgColumn, folder: AnyPgColumn, list: AnyPgColumn): SQL {
  return sql`num_nonnulls(${space}, ${folder}, ${list}) <= 1`;
}

export const connections = pgTable(
  'connections',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    agentActorId: uuid('agent_actor_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    tokenHash: text('token_hash'),
    oauthClientId: uuid('oauth_client_id'),
    scopes: text('scopes').array().notNull(),
    createdByUserId: uuid('created_by_user_id').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'connections_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'connections_agent_fk',
      columns: [t.workspaceId, t.agentActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({ name: 'connections_created_by_fk', columns: [t.createdByUserId], foreignColumns: [users.id] }),
    foreignKey({ name: 'connections_oauth_client_fk', columns: [t.oauthClientId], foreignColumns: [oauthClients.id] }),
    unique('connections_token_hash_unique').on(t.tokenHash),
    unique('connections_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('connections_agent_idx').on(t.workspaceId, t.agentActorId),
    check('connections_name_check', trimmedText(t.name, 200)),
    check('connections_kind_check', textIn(t.kind, CONNECTION_KINDS)),
    check('connections_scopes_check', textArrayWithin(t.scopes, CONNECTION_SCOPES)),
    check('connections_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('connections_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      'connections_kind_shape_check',
      sql`(${t.kind} = 'token' and ${t.tokenHash} is not null and ${t.oauthClientId} is null) or (${t.kind} = 'oauth' and ${t.tokenHash} is null and ${t.oauthClientId} is not null and ${t.expiresAt} is null)`,
    ),
  ],
);

export const connectionPlaces = pgTable(
  'connection_places',
  {
    workspaceId: workspaceId(),
    connectionId: uuid('connection_id').notNull(),
    position: integer('position').notNull(),
    spaceId: uuid('space_id'),
    folderId: uuid('folder_id'),
    listId: uuid('list_id'),
  },
  (t) => [
    primaryKey({ name: 'connection_places_pk', columns: [t.workspaceId, t.connectionId, t.position] }),
    foreignKey({
      name: 'connection_places_connection_fk',
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connections.workspaceId, connections.id],
    }),
    foreignKey({
      name: 'connection_places_space_fk',
      columns: [t.workspaceId, t.spaceId],
      foreignColumns: [spaces.workspaceId, spaces.id],
    }),
    foreignKey({
      name: 'connection_places_folder_fk',
      columns: [t.workspaceId, t.folderId],
      foreignColumns: [folders.workspaceId, folders.id],
    }),
    foreignKey({
      name: 'connection_places_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    unique('connection_places_unique').on(t.workspaceId, t.connectionId, t.spaceId, t.folderId, t.listId).nullsNotDistinct(),
    check('connection_places_check', atMostOnePlace(t.spaceId, t.folderId, t.listId)),
    check('connection_places_position_check', sql`${t.position} >= 0`),
  ],
);

export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    agentActorId: uuid('agent_actor_id').notNull(),
    authorizedByUserId: uuid('authorized_by_user_id').notNull(),
    name: text('name').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'agent_sessions_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'agent_sessions_agent_fk',
      columns: [t.workspaceId, t.agentActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({ name: 'agent_sessions_authorized_by_fk', columns: [t.authorizedByUserId], foreignColumns: [users.id] }),
    unique('agent_sessions_workspace_id_unique').on(t.workspaceId, t.id),
    uniqueIndex('agent_sessions_one_open_per_agent_idx')
      .on(t.workspaceId, t.agentActorId)
      .where(sql`${t.endedAt} is null`),
    check('agent_sessions_name_check', trimmedText(t.name, 200)),
    check('agent_sessions_expiry_check', sql`${t.expiresAt} > ${t.startedAt}`),
    check('agent_sessions_ended_check', sql`${t.endedAt} between ${t.startedAt} and ${t.expiresAt}`),
  ],
);

export const mcpUploadTickets = pgTable(
  'mcp_upload_tickets',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    tokenId: uuid('token_id').notNull(),
    agentActorId: uuid('agent_actor_id').notNull(),
    ownerItemId: uuid('owner_item_id').notNull(),
    ticketHash: text('ticket_hash').notNull(),
    fileName: text('file_name').notNull(),
    contentType: text('content_type'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({ name: 'mcp_upload_tickets_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'mcp_upload_tickets_token_fk',
      columns: [t.workspaceId, t.tokenId],
      foreignColumns: [connections.workspaceId, connections.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'mcp_upload_tickets_agent_fk',
      columns: [t.workspaceId, t.agentActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'mcp_upload_tickets_owner_fk',
      columns: [t.workspaceId, t.ownerItemId],
      foreignColumns: [items.workspaceId, items.id],
    }).onDelete('cascade'),
    unique('mcp_upload_tickets_ticket_hash_unique').on(t.ticketHash),
    index('mcp_upload_tickets_token_idx').on(t.workspaceId, t.tokenId, t.expiresAt),
    check('mcp_upload_tickets_hash_check', sql`${t.ticketHash} ~ '^[0-9a-f]{64}$'`),
    check('mcp_upload_tickets_file_name_check', sql`char_length(${t.fileName}) between 1 and 255`),
    check('mcp_upload_tickets_content_type_check', sql`${t.contentType} is null or char_length(${t.contentType}) between 1 and 255`),
    check('mcp_upload_tickets_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export const mcpDownloadTickets = pgTable(
  'mcp_download_tickets',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    tokenId: uuid('token_id').notNull(),
    agentActorId: uuid('agent_actor_id').notNull(),
    fileItemId: uuid('file_item_id').notNull(),
    ticketHash: text('ticket_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({ name: 'mcp_download_tickets_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'mcp_download_tickets_token_fk',
      columns: [t.workspaceId, t.tokenId],
      foreignColumns: [connections.workspaceId, connections.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'mcp_download_tickets_agent_fk',
      columns: [t.workspaceId, t.agentActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'mcp_download_tickets_file_fk',
      columns: [t.workspaceId, t.fileItemId],
      foreignColumns: [files.workspaceId, files.itemId],
    }).onDelete('cascade'),
    unique('mcp_download_tickets_ticket_hash_unique').on(t.ticketHash),
    index('mcp_download_tickets_token_idx').on(t.workspaceId, t.tokenId, t.expiresAt),
    check('mcp_download_tickets_hash_check', sql`${t.ticketHash} ~ '^[0-9a-f]{64}$'`),
    check('mcp_download_tickets_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export const oauthGrants = pgTable(
  'oauth_grants',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    connectionId: uuid('connection_id').notNull(),
    codeHash: text('code_hash').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    resource: text('resource').notNull(),
    createdAt: createdAt(),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }).notNull(),
    codeUsedAt: timestamp('code_used_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'oauth_grants_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'oauth_grants_connection_fk',
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connections.workspaceId, connections.id],
    }).onDelete('cascade'),
    unique('oauth_grants_workspace_id_unique').on(t.workspaceId, t.id),
    unique('oauth_grants_connection_unique').on(t.workspaceId, t.connectionId),
    unique('oauth_grants_code_hash_unique').on(t.codeHash),
    check('oauth_grants_code_hash_check', hex64(t.codeHash)),
    check('oauth_grants_challenge_check', sql`${t.codeChallenge} ~ '^[A-Za-z0-9_-]{43}$'`),
    check('oauth_grants_code_expiry_check', sql`${t.codeExpiresAt} > ${t.createdAt}`),
  ],
);

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    grantId: uuid('grant_id').notNull(),
    kind: text('kind').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'oauth_tokens_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'oauth_tokens_grant_fk',
      columns: [t.workspaceId, t.grantId],
      foreignColumns: [oauthGrants.workspaceId, oauthGrants.id],
    }).onDelete('cascade'),
    unique('oauth_tokens_token_hash_unique').on(t.tokenHash),
    index('oauth_tokens_grant_idx').on(t.workspaceId, t.grantId),
    check('oauth_tokens_kind_check', sql`${t.kind} in ('access', 'refresh')`),
    check('oauth_tokens_token_hash_check', hex64(t.tokenHash)),
    check('oauth_tokens_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
