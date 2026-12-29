import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { agentSessions } from './agents.ts';
import { code, createdAt, primaryId, timestampTz, TITLE_MAX_LENGTH, trimmedText, workspaceId } from './columns.ts';
import { importNoteKind, importNoteStatus } from './enums.ts';
import { folders, lists, spaces } from './hierarchy.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';
import { DOC_MAX_BYTES } from './limits.ts';

export const importJobs = pgTable(
  'import_jobs',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    sessionId: uuid('session_id').notNull(),
    agentActorId: uuid('agent_actor_id').notNull(),
    vault: text('vault').notNull(),
    total: integer('total').notNull(),
    startedAt: timestampTz('started_at').notNull().defaultNow(),
    finishedAt: timestampTz('finished_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'import_jobs_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [agentSessions.workspaceId, agentSessions.id],
    }),
    foreignKey({
      name: 'import_jobs_agent_fk',
      columns: [t.workspaceId, t.agentActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('import_jobs_workspace_id_unique').on(t.workspaceId, t.id),
    index('import_jobs_started_idx').on(t.workspaceId, t.startedAt, t.id),
    check('import_jobs_vault_check', trimmedText(t.vault, 200)),
    check('import_jobs_total_check', sql`${t.total} >= 0`),
    check('import_jobs_finished_check', sql`${t.finishedAt} >= ${t.startedAt}`),
  ],
);

export const importNotes = pgTable(
  'import_notes',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    importJobId: uuid('import_job_id').notNull(),
    vaultPath: text('vault_path').notNull(),
    title: text('title').notNull(),
    kind: importNoteKind('kind').notNull(),
    status: importNoteStatus('status').notNull(),
    targetItemId: uuid('target_item_id'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'`),
    errorCode: text('error_code'),
    rawContent: text('raw_content'),
    attempts: integer('attempts').notNull().default(0),
    spaceId: uuid('space_id'),
    folderId: uuid('folder_id'),
    listId: uuid('list_id'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'import_notes_job_fk',
      columns: [t.workspaceId, t.importJobId],
      foreignColumns: [importJobs.workspaceId, importJobs.id],
    }),
    foreignKey({
      name: 'import_notes_target_fk',
      columns: [t.workspaceId, t.targetItemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'import_notes_space_fk',
      columns: [t.workspaceId, t.spaceId],
      foreignColumns: [spaces.workspaceId, spaces.id],
    }),
    foreignKey({
      name: 'import_notes_folder_fk',
      columns: [t.workspaceId, t.folderId],
      foreignColumns: [folders.workspaceId, folders.id],
    }),
    foreignKey({
      name: 'import_notes_list_fk',
      columns: [t.workspaceId, t.listId],
      foreignColumns: [lists.workspaceId, lists.id],
    }),
    unique('import_notes_workspace_id_unique').on(t.workspaceId, t.id),
    unique('import_notes_job_path_unique').on(t.workspaceId, t.importJobId, t.vaultPath),
    unique('import_notes_job_id_unique').on(t.workspaceId, t.importJobId, t.id),
    check('import_notes_vault_path_check', sql`char_length(${t.vaultPath}) between 1 and 1024`),
    check('import_notes_title_check', trimmedText(t.title, TITLE_MAX_LENGTH)),
    check('import_notes_error_code_check', code(t.errorCode)),
    check('import_notes_raw_content_check', sql`octet_length(${t.rawContent}) <= ${sql.raw(String(DOC_MAX_BYTES))}`),
    check('import_notes_attempts_check', sql`${t.attempts} >= 0`),
    check('import_notes_location_check', sql`num_nonnulls(${t.spaceId}, ${t.folderId}, ${t.listId}) <= 1`),
    check('import_notes_task_location_check', sql`${t.kind} <> 'task' or (${t.spaceId} is null and ${t.folderId} is null)`),
    check(
      'import_notes_status_check',
      sql`(${t.status} = 'imported' and ${t.targetItemId} is not null and ${t.errorCode} is null and ${t.rawContent} is null)
        or (${t.status} = 'failed' and ${t.errorCode} is not null and ${t.targetItemId} is null)`,
    ),
  ],
);

export const importUnresolvedLinks = pgTable(
  'import_unresolved_links',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    importJobId: uuid('import_job_id').notNull(),
    fromNoteId: uuid('from_note_id').notNull(),
    target: text('target').notNull(),
    suggestionItemId: uuid('suggestion_item_id'),
    resolvedItemId: uuid('resolved_item_id'),
    resolvedAt: timestampTz('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'import_unresolved_links_note_fk',
      columns: [t.workspaceId, t.importJobId, t.fromNoteId],
      foreignColumns: [importNotes.workspaceId, importNotes.importJobId, importNotes.id],
    }),
    foreignKey({
      name: 'import_unresolved_links_suggestion_fk',
      columns: [t.workspaceId, t.suggestionItemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    foreignKey({
      name: 'import_unresolved_links_resolved_fk',
      columns: [t.workspaceId, t.resolvedItemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    unique('import_unresolved_links_workspace_id_unique').on(t.workspaceId, t.id),
    unique('import_unresolved_links_note_target_unique').on(t.workspaceId, t.fromNoteId, t.target),
    check('import_unresolved_links_target_check', trimmedText(t.target, 500)),
    check('import_unresolved_links_resolved_check', sql`(${t.resolvedItemId} is null) = (${t.resolvedAt} is null)`),
  ],
);
