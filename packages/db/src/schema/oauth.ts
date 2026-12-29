import { CONNECTION_SCOPES } from '@physalis/contracts';
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, hex64, primaryId, trimmedText } from './columns.ts';

export const OAUTH_CLIENT_KINDS = ['registered', 'metadata_document'] as const;

export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: primaryId(),
    clientId: text('client_id').notNull(),
    kind: text('kind').notNull(),
    clientName: text('client_name').notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    createdAt: createdAt(),
    authorizedAt: timestamp('authorized_at', { withTimezone: true }),
    metadataExpiresAt: timestamp('metadata_expires_at', { withTimezone: true }),
  },
  (t) => [
    unique('oauth_clients_client_id_unique').on(t.clientId),
    check('oauth_clients_client_id_check', sql`char_length(${t.clientId}) between 1 and 2000`),
    check('oauth_clients_kind_check', sql`${t.kind} in ('registered', 'metadata_document')`),
    check('oauth_clients_name_check', trimmedText(t.clientName, 200)),
    check('oauth_clients_redirect_uris_check', sql`cardinality(${t.redirectUris}) between 1 and 10`),
    check('oauth_clients_metadata_check', sql`(${t.kind} = 'metadata_document') = (${t.metadataExpiresAt} is not null)`),
  ],
);

export const oauthAuthorizationRequests = pgTable(
  'oauth_authorization_requests',
  {
    id: primaryId(),
    clientRef: uuid('client_ref').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    state: text('state').notNull(),
    resource: text('resource').notNull(),
    issuer: text('issuer').notNull(),
    requestedScopes: text('requested_scopes').array().notNull(),
    bindingHash: text('binding_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({ name: 'oauth_authorization_requests_client_fk', columns: [t.clientRef], foreignColumns: [oauthClients.id] }).onDelete('cascade'),
    index('oauth_authorization_requests_expiry_idx').on(t.expiresAt),
    check('oauth_authorization_requests_challenge_check', sql`${t.codeChallenge} ~ '^[A-Za-z0-9_-]{43}$'`),
    check('oauth_authorization_requests_state_check', sql`char_length(${t.state}) between 1 and 1000`),
    check(
      'oauth_authorization_requests_scopes_check',
      sql`${t.requestedScopes} <@ array[${sql.raw(CONNECTION_SCOPES.map((scope) => `'${scope}'`).join(', '))}]::text[]`,
    ),
    check('oauth_authorization_requests_binding_check', hex64(t.bindingHash)),
    check('oauth_authorization_requests_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
