import {
  createAttachment,
  createChecklist,
  createContentScope,
  createFavorite,
  createImportJob,
  createImportNote,
  createLink,
  createMutationPlan,
  createView,
  expectPostgresRefusal,
  insertCommentRow,
  insertDocRow,
  insertNotificationRow,
  insertReminderRow,
  insertTaskRow,
  openTestDb,
  PG_ERROR,
  setFieldValue,
  tagItem,
  type ContentScope,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checklistItems, docOperations, docs, fieldLists, fieldOptions, files, importUnresolvedLinks, mutationPlans } from './schema/index.ts';

let testDb: TestDb;
let foreign: ContentScope;

beforeAll(async () => {
  testDb = await openTestDb();
  foreign = await createContentScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

type Case = (own: ContentScope, target: ContentScope) => PromiseLike<unknown>;

const db = () => testDb.db;

const CASES: Record<string, Case> = {
  item_tags_item_fk: (o, t) => tagItem(db(), { workspaceId: o.workspaceId, itemId: t.taskId, tagId: o.tagId }),
  item_tags_tag_fk: (o, t) => tagItem(db(), { workspaceId: o.workspaceId, itemId: o.taskId, tagId: t.tagId }),
  field_options_field_fk: (o, t) =>
    db().insert(fieldOptions).values({ workspaceId: o.workspaceId, fieldId: t.dropdownFieldId, label: 'New', color: 'blue', position: 'a9' }),
  field_lists_field_fk: (o, t) => db().insert(fieldLists).values({ workspaceId: o.workspaceId, fieldId: t.dropdownFieldId, listId: o.listId }),
  field_lists_list_fk: (o, t) => db().insert(fieldLists).values({ workspaceId: o.workspaceId, fieldId: o.dropdownFieldId, listId: t.listId }),
  field_values_item_fk: (o, t) =>
    setFieldValue(db(), { workspaceId: o.workspaceId, itemId: t.taskId, fieldId: o.textFieldId, fieldType: 'text' }),
  field_values_field_fk: (o, t) =>
    setFieldValue(db(), { workspaceId: o.workspaceId, itemId: o.taskId, fieldId: t.textFieldId, fieldType: 'text' }),
  field_values_option_fk: (o, t) =>
    setFieldValue(db(), {
      workspaceId: o.workspaceId,
      itemId: o.taskId,
      fieldId: o.dropdownFieldId,
      fieldType: 'dropdown',
      optionId: t.optionId,
    }),
  checklists_item_fk: (o, t) => createChecklist(db(), { workspaceId: o.workspaceId, itemId: t.taskId }),
  checklist_items_checklist_fk: (o, t) =>
    db().insert(checklistItems).values({ workspaceId: o.workspaceId, checklistId: t.checklistId, text: 'Step', position: 'a0' }),
  comments_item_fk: (o, t) => insertCommentRow(db(), { workspaceId: o.workspaceId, itemId: t.taskId, authorActorId: o.actorId }),
  comments_author_fk: (o, t) => insertCommentRow(db(), { workspaceId: o.workspaceId, itemId: o.taskId, authorActorId: t.actorId }),
  comments_session_fk: (o, t) =>
    insertCommentRow(db(), { workspaceId: o.workspaceId, itemId: o.taskId, authorActorId: o.agentId, sessionId: t.sessionId }),
  favorites_actor_fk: (o, t) => createFavorite(db(), { workspaceId: o.workspaceId, actorId: t.actorId, listId: o.listId }),
  favorites_list_fk: (o, t) => createFavorite(db(), { workspaceId: o.workspaceId, actorId: o.actorId, listId: t.listId }),
  favorites_item_fk: (o, t) => createFavorite(db(), { workspaceId: o.workspaceId, actorId: o.actorId, itemId: t.taskId }),
  views_list_fk: (o, t) => createView(db(), { workspaceId: o.workspaceId, listId: t.listId }),
  reminders_item_fk: (o, t) => insertReminderRow(db(), { workspaceId: o.workspaceId, itemId: t.taskId, authorActorId: o.actorId }),
  reminders_author_fk: (o, t) => insertReminderRow(db(), { workspaceId: o.workspaceId, itemId: o.taskId, authorActorId: t.actorId }),
  notifications_recipient_fk: (o, t) =>
    insertNotificationRow(db(), { workspaceId: o.workspaceId, recipientActorId: t.actorId, itemId: o.taskId, reminderId: o.reminderId }),
  notifications_item_fk: (o, t) =>
    insertNotificationRow(db(), { workspaceId: o.workspaceId, recipientActorId: o.actorId, itemId: t.taskId, reminderId: o.reminderId }),
  notifications_reminder_fk: (o, t) =>
    insertNotificationRow(db(), { workspaceId: o.workspaceId, recipientActorId: o.actorId, itemId: o.taskId, reminderId: t.reminderId }),
  links_from_fk: (o, t) =>
    createLink(db(), { workspaceId: o.workspaceId, fromItemId: t.taskId, toItemId: o.otherTaskId, authorActorId: o.actorId }),
  links_to_fk: (o, t) =>
    createLink(db(), { workspaceId: o.workspaceId, fromItemId: o.otherTaskId, toItemId: t.taskId, authorActorId: o.actorId }),
  links_author_fk: (o, t) =>
    createLink(db(), { workspaceId: o.workspaceId, fromItemId: o.taskId, toItemId: o.otherTaskId, authorActorId: t.actorId }),
  mutation_plans_session_fk: (o, t) =>
    createMutationPlan(db(), { workspaceId: o.workspaceId, agentActorId: o.agentId, sessionId: t.sessionId }),
  mutation_plans_agent_fk: (o, t) =>
    createMutationPlan(db(), { workspaceId: o.workspaceId, agentActorId: t.agentId, sessionId: o.sessionId }),
  mutation_plans_decided_by_fk: async (o, t) => {
    const { plan } = await createMutationPlan(db(), { workspaceId: o.workspaceId, agentActorId: o.agentId, sessionId: o.sessionId });
    return db()
      .update(mutationPlans)
      .set({ state: 'rejected', decidedAt: sql`now()`, decidedByActorId: t.actorId })
      .where(and(eq(mutationPlans.workspaceId, o.workspaceId), eq(mutationPlans.id, plan.id)))
      .returning({ id: mutationPlans.id });
  },
  docs_item_fk: (o, t) => db().insert(docs).values({ workspaceId: o.workspaceId, itemId: t.bareDocItemId, spaceId: o.spaceId, position: 'a0' }),
  docs_space_fk: (o, t) => insertDocRow(db(), { workspaceId: o.workspaceId, authorActorId: o.actorId, spaceId: t.spaceId }),
  docs_folder_fk: (o, t) => insertDocRow(db(), { workspaceId: o.workspaceId, authorActorId: o.actorId, folderId: t.folderId }),
  docs_list_fk: (o, t) => insertDocRow(db(), { workspaceId: o.workspaceId, authorActorId: o.actorId, listId: t.listId }),
  doc_operations_doc_fk: (o, t) =>
    db().insert(docOperations).values({ workspaceId: o.workspaceId, docItemId: t.docId, actorId: o.actorId, kind: 'append', key: 'key', contentMd: 'text' }),
  doc_operations_actor_fk: (o, t) =>
    db().insert(docOperations).values({ workspaceId: o.workspaceId, docItemId: o.docId, actorId: t.actorId, kind: 'append', key: 'key', contentMd: 'text' }),
  doc_operations_session_fk: (o, t) =>
    db().insert(docOperations).values({
      workspaceId: o.workspaceId,
      docItemId: o.docId,
      actorId: o.agentId,
      sessionId: t.sessionId,
      kind: 'append',
      key: 'key',
      contentMd: 'text',
    }),
  files_item_fk: (o, t) =>
    db().insert(files).values({ workspaceId: o.workspaceId, itemId: t.bareFileItemId, storageKey: randomUUID(), mimeType: 'text/plain' }),
  attachments_owner_fk: (o, t) =>
    createAttachment(db(), { workspaceId: o.workspaceId, ownerItemId: t.taskId, fileItemId: o.fileId, authorActorId: o.actorId }),
  attachments_file_fk: (o, t) =>
    createAttachment(db(), { workspaceId: o.workspaceId, ownerItemId: o.taskId, fileItemId: t.fileId, authorActorId: o.actorId }),
  attachments_author_fk: (o, t) =>
    createAttachment(db(), { workspaceId: o.workspaceId, ownerItemId: o.taskId, fileItemId: o.fileId, authorActorId: t.actorId }),
  import_jobs_session_fk: (o, t) =>
    createImportJob(db(), { workspaceId: o.workspaceId, sessionId: t.sessionId, agentActorId: o.agentId }),
  import_jobs_agent_fk: (o, t) =>
    createImportJob(db(), { workspaceId: o.workspaceId, sessionId: o.sessionId, agentActorId: t.agentId }),
  import_notes_job_fk: (o, t) => createImportNote(db(), { workspaceId: o.workspaceId, importJobId: t.jobId }),
  import_notes_target_fk: (o, t) =>
    createImportNote(db(), {
      workspaceId: o.workspaceId,
      importJobId: o.jobId,
      status: 'imported',
      errorCode: null,
      targetItemId: t.taskId,
    }),
  import_notes_space_fk: (o, t) => createImportNote(db(), { workspaceId: o.workspaceId, importJobId: o.jobId, spaceId: t.spaceId }),
  import_notes_folder_fk: (o, t) => createImportNote(db(), { workspaceId: o.workspaceId, importJobId: o.jobId, folderId: t.folderId }),
  import_notes_list_fk: (o, t) => createImportNote(db(), { workspaceId: o.workspaceId, importJobId: o.jobId, listId: t.listId }),
  import_unresolved_links_note_fk: (o, t) =>
    db().insert(importUnresolvedLinks).values({ workspaceId: o.workspaceId, importJobId: o.jobId, fromNoteId: t.noteId, target: 'Note' }),
  import_unresolved_links_suggestion_fk: (o, t) =>
    db().insert(importUnresolvedLinks).values({
      workspaceId: o.workspaceId,
      importJobId: o.jobId,
      fromNoteId: o.noteId,
      target: 'Note',
      suggestionItemId: t.taskId,
    }),
  import_unresolved_links_resolved_fk: (o, t) =>
    db().insert(importUnresolvedLinks).values({
      workspaceId: o.workspaceId,
      importJobId: o.jobId,
      fromNoteId: o.noteId,
      target: 'Note',
      resolvedItemId: t.taskId,
      resolvedAt: new Date(),
    }),
  tasks_recurrence_spawned_task_fk: (o, t) =>
    insertTaskRow(db(), {
      workspaceId: o.workspaceId,
      authorActorId: o.actorId,
      listId: o.listId,
      statusId: o.statusId,
      recurrenceSpawnedTaskId: t.otherTaskId,
    }),
};

describe('[db:content-workspace-isolation] no new relation crosses workspaces', () => {
  it.each(Object.keys(CASES))(
    '[db:content-workspace-isolation] %s refuses the parent from another workspace and accepts the one from its own',
    async (name) => {
      const run = CASES[name];
      if (run === undefined) throw new Error(`Case ${name} has no function.`);
      const own = await createContentScope(testDb.db);

      await expectPostgresRefusal(run(own, foreign), { code: PG_ERROR.foreignKeyViolation, constraint: name });

      await expect(Promise.resolve(run(own, own))).resolves.toBeDefined();
    },
  );

  it('[db:content-workspace-isolation] the cases cover every composite foreign key of the new tables, with none left over', async () => {
    const result = await testDb.pool.query<{ name: string }>(
      `SELECT c.conname AS name FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE c.contype = 'f' AND n.nspname = 'public'
         AND c.confrelid::regclass::text NOT IN ('workspaces', 'users')
         AND (c.conrelid::regclass::text = ANY($1::text[]) OR c.conname = 'tasks_recurrence_spawned_task_fk')`,
      [NEW_TABLES],
    );
    expect(result.rows.map((row) => row.name).sort()).toEqual(Object.keys(CASES).sort());
  });
});

const NEW_TABLES = [
  'item_tags',
  'field_options',
  'field_lists',
  'field_values',
  'checklists',
  'checklist_items',
  'comments',
  'favorites',
  'views',
  'reminders',
  'notifications',
  'links',
  'mutation_plans',
  'docs',
  'doc_operations',
  'files',
  'attachments',
  'import_jobs',
  'import_notes',
  'import_unresolved_links',
];
