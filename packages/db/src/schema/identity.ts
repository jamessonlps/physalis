import { sql } from 'drizzle-orm';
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
} from 'drizzle-orm/pg-core';
import { createdAt, hex64, primaryId, trimmedText, workspaceId } from './columns.ts';
import { actorKind, identityProvider, memberRole, throttleScope } from './enums.ts';

export const users = pgTable(
  'users',
  {
    id: primaryId(),
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    timezone: text('timezone').notNull().default('America/Sao_Paulo'),
    locale: text('locale').notNull().default('en'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('users_email_unique').on(t.email),
    check('users_email_check', sql`${t.email} = lower(${t.email}) and ${t.email} ~ '^[^\\s@]+@[^\\s@]+$'`),
    check('users_timezone_check', sql`char_length(${t.timezone}) > 0`),
    check('users_locale_check', sql`${t.locale} in ('en', 'pt-BR')`),
  ],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: primaryId(),
    userId: uuid('user_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'auth_sessions_user_fk', columns: [t.userId], foreignColumns: [users.id] }),
    unique('auth_sessions_token_hash_unique').on(t.tokenHash),
    check('auth_sessions_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: primaryId(),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [check('workspaces_name_check', trimmedText(t.name, 200))],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: workspaceId(),
    userId: uuid('user_id').notNull(),
    role: memberRole('role').notNull().default('owner'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'workspace_members_pkey', columns: [t.workspaceId, t.userId] }),
    foreignKey({
      name: 'workspace_members_workspace_fk',
      columns: [t.workspaceId],
      foreignColumns: [workspaces.id],
    }),
    foreignKey({ name: 'workspace_members_user_fk', columns: [t.userId], foreignColumns: [users.id] }),
  ],
);

export const actors = pgTable(
  'actors',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    kind: actorKind('kind').notNull(),
    userId: uuid('user_id'),
    name: text('name').notNull(),
    systemKey: text('system_key'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: 'actors_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'actors_member_fk',
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }),
    unique('actors_workspace_id_unique').on(t.workspaceId, t.id),
    unique('actors_workspace_user_unique').on(t.workspaceId, t.userId),
    uniqueIndex('actors_system_key_unique_idx')
      .on(t.workspaceId, t.systemKey)
      .where(sql`${t.systemKey} is not null`),
    check('actors_kind_user_check', sql`(${t.kind} = 'user') = (${t.userId} is not null)`),
    check('actors_system_key_check', sql`${t.systemKey} is null or (${t.kind} = 'agent' and ${t.systemKey} in ('brain'))`),
    check('actors_name_check', trimmedText(t.name, 200)),
  ],
);

export const userIdentities = pgTable(
  'user_identities',
  {
    id: primaryId(),
    userId: uuid('user_id').notNull(),
    provider: identityProvider('provider').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'user_identities_user_fk', columns: [t.userId], foreignColumns: [users.id] }),
    unique('user_identities_provider_subject_unique').on(t.provider, t.subject),
    unique('user_identities_user_provider_unique').on(t.userId, t.provider),
    check('user_identities_subject_check', sql`char_length(${t.subject}) between 1 and 255`),
    check('user_identities_email_check', sql`${t.email} = lower(${t.email}) and ${t.email} ~ '^[^\\s@]+@[^\\s@]+$'`),
  ],
);

export const authThrottle = pgTable(
  'auth_throttle',
  {
    scope: throttleScope('scope').notNull(),
    keyHash: text('key_hash').notNull(),
    failures: integer('failures').notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    blockedUntil: timestamp('blocked_until', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'auth_throttle_pkey', columns: [t.scope, t.keyHash] }),
    index('auth_throttle_updated_idx').on(t.updatedAt),
    check('auth_throttle_key_hash_check', hex64(t.keyHash)),
    check('auth_throttle_failures_check', sql`${t.failures} >= 1`),
    check('auth_throttle_blocked_check', sql`${t.blockedUntil} > ${t.windowStart}`),
  ],
);
