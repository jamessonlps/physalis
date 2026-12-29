import {
  createContentScope,
  createImportJob,
  createImportNote,
  expectPostgresRefusal,
  openTestDb,
  PG_ERROR,
  type ContentScope,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importUnresolvedLinks } from './schema/index.ts';

let testDb: TestDb;
let a: ContentScope;

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createContentScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const check = PG_ERROR.checkViolation;
const MIB = 1024 * 1024;
const db = () => testDb.db;

const newJob = (overrides: Partial<Parameters<typeof createImportJob>[1]> = {}) =>
  createImportJob(db(), { workspaceId: a.workspaceId, sessionId: a.sessionId, agentActorId: a.agentId, ...overrides });

const newNote = (overrides: Partial<Parameters<typeof createImportNote>[1]> = {}) =>
  createImportNote(db(), { workspaceId: a.workspaceId, importJobId: a.jobId, ...overrides });

describe('import: jobs', () => {
  it('the job has a vault name of 1 to 200 characters, a non-negative total, and an end after the start', async () => {
    await expectPostgresRefusal(newJob({ vault: '' }), { code: check, constraint: 'import_jobs_vault_check' });
    await expectPostgresRefusal(newJob({ vault: 'x'.repeat(201) }), { code: check, constraint: 'import_jobs_vault_check' });
    await expectPostgresRefusal(newJob({ total: -1 }), { code: check, constraint: 'import_jobs_total_check' });
    const startedAt = new Date('2026-11-12T10:00:00Z');
    await expectPostgresRefusal(newJob({ startedAt, finishedAt: new Date('2026-11-12T09:59:59Z') }), {
      code: check,
      constraint: 'import_jobs_finished_check',
    });
    await expect(newJob({ total: 0, startedAt, finishedAt: startedAt })).resolves.toBeDefined();
    await expect(newJob()).resolves.toMatchObject({ finishedAt: null });
  });
});

describe('import: notes', () => {
  const state = { code: check, constraint: 'import_notes_status_check' };

  it('[db:import-note-state] an imported note without a destination, a failed note without a code, and raw content above 1 MiB are refused', async () => {
    await expectPostgresRefusal(newNote({ status: 'imported', errorCode: null }), state);
    await expectPostgresRefusal(newNote({ status: 'imported', targetItemId: a.taskId }), state);
    await expectPostgresRefusal(newNote({ status: 'imported', errorCode: null, targetItemId: a.taskId, rawContent: '# content' }), state);
    await expectPostgresRefusal(newNote({ errorCode: null }), state);
    await expectPostgresRefusal(newNote({ targetItemId: a.taskId }), state);
    await expectPostgresRefusal(newNote({ errorCode: 'Error reading the note' }), { code: check, constraint: 'import_notes_error_code_check' });

    await expect(newNote({ rawContent: 'a'.repeat(MIB) })).resolves.toBeDefined();
    const size = { code: check, constraint: 'import_notes_raw_content_check' };
    await expectPostgresRefusal(newNote({ rawContent: 'a'.repeat(MIB + 1) }), size);
    await expectPostgresRefusal(newNote({ rawContent: 'é'.repeat(MIB / 2 + 1) }), size);

    await expect(newNote({ status: 'imported', errorCode: null, targetItemId: a.taskId })).resolves.toMatchObject({
      status: 'imported',
      tags: [],
      attempts: 0,
    });
    await expect(newNote({ errorCode: 'note_unreadable', tags: ['personal', 'ideas'], attempts: 2, rawContent: 'text' })).resolves.toMatchObject({
      tags: ['personal', 'ideas'],
      attempts: 2,
    });
  });

  it('the requested destination is at most one location, and the task only accepts a list', async () => {
    await expectPostgresRefusal(newNote({ spaceId: a.spaceId, listId: a.listId }), { code: check, constraint: 'import_notes_location_check' });
    await expectPostgresRefusal(newNote({ spaceId: a.spaceId, folderId: a.folderId }), { code: check, constraint: 'import_notes_location_check' });
    const task = { code: check, constraint: 'import_notes_task_location_check' };
    await expectPostgresRefusal(newNote({ kind: 'task', spaceId: a.spaceId }), task);
    await expectPostgresRefusal(newNote({ kind: 'task', folderId: a.folderId }), task);
    await expect(newNote({ kind: 'task', listId: a.listId })).resolves.toBeDefined();
    await expect(newNote({ kind: 'doc', spaceId: a.spaceId })).resolves.toBeDefined();
    await expect(newNote({ kind: 'doc', folderId: a.folderId })).resolves.toBeDefined();
    await expect(newNote({ kind: 'task' })).resolves.toBeDefined();
  });

  it('the path in the vault is unique per job, and the title, path and attempts have limits', async () => {
    const job = await newJob();
    await newNote({ importJobId: job.id, vaultPath: 'folder/note.md' });
    await expectPostgresRefusal(newNote({ importJobId: job.id, vaultPath: 'folder/note.md' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'import_notes_job_path_unique',
    });
    await expect(newNote({ vaultPath: 'folder/note.md' })).resolves.toBeDefined();
    await expectPostgresRefusal(newNote({ vaultPath: '' }), { code: check, constraint: 'import_notes_vault_path_check' });
    await expectPostgresRefusal(newNote({ vaultPath: 'x'.repeat(1025) }), { code: check, constraint: 'import_notes_vault_path_check' });
    await expectPostgresRefusal(newNote({ title: ' with space' }), { code: check, constraint: 'import_notes_title_check' });
    await expectPostgresRefusal(newNote({ attempts: -1 }), { code: check, constraint: 'import_notes_attempts_check' });
  });
});

describe('import: unresolved links', () => {
  const link = (overrides: Partial<typeof importUnresolvedLinks.$inferInsert> = {}) =>
    db()
      .insert(importUnresolvedLinks)
      .values({ workspaceId: a.workspaceId, importJobId: a.jobId, fromNoteId: a.noteId, target: 'Other note', ...overrides });

  it('[db:unique-import-link] the same target twice in the note is refused, and so is a note from another job', async () => {
    const note = await newNote();
    await link({ fromNoteId: note.id, target: 'Project X' });

    await expectPostgresRefusal(link({ fromNoteId: note.id, target: 'Project X' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'import_unresolved_links_note_target_unique',
    });
    await expect(link({ fromNoteId: note.id, target: 'Project Y' })).resolves.toBeDefined();
    await expect(link({ target: 'Project X' })).resolves.toBeDefined();

    const otherJob = await newJob();
    await expectPostgresRefusal(link({ importJobId: otherJob.id, fromNoteId: note.id, target: 'New' }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'import_unresolved_links_note_fk',
    });
  });

  it('the resolved link has the item and the date together, and the target has 1 to 500 characters', async () => {
    const resolved = { code: check, constraint: 'import_unresolved_links_resolved_check' };
    await expectPostgresRefusal(link({ target: 'a', resolvedItemId: a.taskId }), resolved);
    await expectPostgresRefusal(link({ target: 'b', resolvedAt: new Date() }), resolved);
    await expect(link({ target: 'c', resolvedItemId: a.taskId, resolvedAt: new Date(), suggestionItemId: a.otherTaskId })).resolves.toBeDefined();
    await expectPostgresRefusal(link({ target: '' }), { code: check, constraint: 'import_unresolved_links_target_check' });
    await expectPostgresRefusal(link({ target: 'x'.repeat(501) }), { code: check, constraint: 'import_unresolved_links_target_check' });
  });
});
