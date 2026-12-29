import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bytea, code, trimmedText, workspaceId } from './columns.ts';
import { actors, workspaces } from './identity.ts';

export const aiSettings = pgTable(
  'ai_settings',
  {
    workspaceId: workspaceId().primaryKey(),
    revision: bigint('revision', { mode: 'number' }).notNull().default(0),
    appCloudProvider: text('app_cloud_provider'),
    appCloudModel: text('app_cloud_model'),
    appLocalProvider: text('app_local_provider'),
    appLocalModel: text('app_local_model'),
    brainEditTasks: boolean('brain_edit_tasks').notNull().default(true),
    brainAttachFiles: boolean('brain_attach_files').notNull().default(true),
    brainEditDocs: boolean('brain_edit_docs').notNull().default(true),
    brainArchiveDocs: boolean('brain_archive_docs').notNull().default(true),
    brainStructure: boolean('brain_structure').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedByActorId: uuid('updated_by_actor_id').notNull(),
  },
  (t) => [
    foreignKey({ name: 'ai_settings_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({ name: 'ai_settings_updated_by_fk', columns: [t.workspaceId, t.updatedByActorId], foreignColumns: [actors.workspaceId, actors.id] }),
    check('ai_settings_revision_check', sql`${t.revision} >= 0`),
    check('ai_settings_app_cloud_pair_check', sql`(${t.appCloudProvider} is null) = (${t.appCloudModel} is null)`),
    check('ai_settings_app_local_pair_check', sql`(${t.appLocalProvider} is null) = (${t.appLocalModel} is null)`),
    check('ai_settings_app_cloud_provider_check', code(t.appCloudProvider)),
    check('ai_settings_app_local_provider_check', code(t.appLocalProvider)),
    check('ai_settings_app_cloud_model_check', trimmedText(t.appCloudModel, 100)),
    check('ai_settings_app_local_model_check', trimmedText(t.appLocalModel, 100)),
  ],
);

export const aiCredentials = pgTable(
  'ai_credentials',
  {
    workspaceId: workspaceId(),
    provider: text('provider').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    nonce: bytea('nonce').notNull(),
    tag: bytea('tag').notNull(),
    keyFingerprint: text('key_fingerprint').notNull(),
    scheme: smallint('scheme').notNull(),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
    setByActorId: uuid('set_by_actor_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'ai_credentials_pk', columns: [t.workspaceId, t.provider] }),
    foreignKey({ name: 'ai_credentials_settings_fk', columns: [t.workspaceId], foreignColumns: [aiSettings.workspaceId] }),
    foreignKey({ name: 'ai_credentials_set_by_fk', columns: [t.workspaceId, t.setByActorId], foreignColumns: [actors.workspaceId, actors.id] }),
    check('ai_credentials_provider_check', sql`${t.provider} in ('anthropic', 'openai', 'google', 'ollama')`),
    check('ai_credentials_ciphertext_check', sql`octet_length(${t.ciphertext}) between 1 and 4096`),
    check('ai_credentials_nonce_check', sql`octet_length(${t.nonce}) = 12`),
    check('ai_credentials_tag_check', sql`octet_length(${t.tag}) = 16`),
    check('ai_credentials_fingerprint_check', sql`${t.keyFingerprint} ~ '^[0-9a-f]{32}$'`),
    check('ai_credentials_scheme_check', sql`${t.scheme} = 1`),
  ],
);
